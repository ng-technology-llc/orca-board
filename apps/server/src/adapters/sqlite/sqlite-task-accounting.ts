import type { DatabaseSync } from "node:sqlite";
import { parseJson } from "@orca-board/contract";
import { z } from "zod";
import {
  createLocalFileSliceReader,
  type FileSliceReaderPort,
} from "../local-file-slice-reader.ts";
import {
  accumulateLinesUsage,
  readFileDeltaSlice,
  type FileDeltaReadOutcome,
  type ReadTranscriptDeltaArgs,
  type ReadTranscriptDeltaResult,
  type RecordTaskAccountingCountsDelta,
  type TaskAccountingInstanceSummary,
  type TaskAccountingSummary,
} from "./task-accounting-transcript.ts";

export const MIGRATION_V9_TASK_ACCOUNTING_SQL = `
  CREATE TABLE hub_task_accounting (
    work_group_id TEXT PRIMARY KEY,
    owner_interventions INTEGER NOT NULL DEFAULT 0,
    elapsed_ms INTEGER NOT NULL DEFAULT 0,
    rework_rounds INTEGER NOT NULL DEFAULT 0,
    post_merge_issues INTEGER NOT NULL DEFAULT 0,
    transcript_unreadable_count INTEGER NOT NULL DEFAULT 0,
    usage_incomplete INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE hub_task_token_cursors (
    work_group_id TEXT NOT NULL,
    role_instance_id TEXT NOT NULL,
    byte_offset INTEGER NOT NULL DEFAULT 0,
    sync_needed INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cache_creation_input_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_input_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    seen_message_ids_json TEXT NOT NULL DEFAULT '[]',
    parse_error_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (work_group_id, role_instance_id)
  ) STRICT;
`;

export interface SqliteTaskAccounting {
  readTranscriptDelta(args: ReadTranscriptDeltaArgs): Promise<ReadTranscriptDeltaResult>;
  readTaskAccounting(workGroupId: string): TaskAccountingSummary | null;
  recordCounts(workGroupId: string, delta: RecordTaskAccountingCountsDelta): void;
  registerPostMergeIssue(workGroupId: string): void;
}

export interface CreateSqliteTaskAccountingOptions {
  readonly fileSliceReader?: FileSliceReaderPort;
  readonly now?: () => string;
}

const TaskAccountingRowSchema = z.object({
  work_group_id: z.string(),
  owner_interventions: z.number().int().nonnegative(),
  elapsed_ms: z.number().int().nonnegative(),
  rework_rounds: z.number().int().nonnegative(),
  post_merge_issues: z.number().int().nonnegative(),
  transcript_unreadable_count: z.number().int().nonnegative(),
  usage_incomplete: z.number().int().min(0).max(1),
});

const CursorRowSchema = z.object({
  work_group_id: z.string(),
  role_instance_id: z.string(),
  byte_offset: z.number().int().nonnegative(),
  sync_needed: z.number().int().min(0).max(1),
  input_tokens: z.number().int().nonnegative(),
  output_tokens: z.number().int().nonnegative(),
  cache_creation_input_tokens: z.number().int().nonnegative(),
  cache_read_input_tokens: z.number().int().nonnegative(),
  total_tokens: z.number().int().nonnegative(),
  seen_message_ids_json: z.string(),
  parse_error_count: z.number().int().nonnegative(),
});

const SeenMessageIdsSchema = z.array(z.string());
const RecordCountsDeltaSchema = z.object({
  ownerInterventions: z.number().int().nonnegative().optional(),
  elapsedMs: z.number().nonnegative().optional(),
  reworkRounds: z.number().int().nonnegative().optional(),
});

const SELECT_ACCOUNTING_SQL =
  "SELECT work_group_id, owner_interventions, elapsed_ms, rework_rounds, post_merge_issues, transcript_unreadable_count, usage_incomplete FROM hub_task_accounting WHERE work_group_id = ?";
const SELECT_CURSORS_FOR_WG_SQL =
  "SELECT work_group_id, role_instance_id, byte_offset, sync_needed, input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, total_tokens, seen_message_ids_json, parse_error_count FROM hub_task_token_cursors WHERE work_group_id = ? ORDER BY rowid ASC";
const SELECT_CURSOR_SQL =
  "SELECT work_group_id, role_instance_id, byte_offset, sync_needed, input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, total_tokens, seen_message_ids_json, parse_error_count FROM hub_task_token_cursors WHERE work_group_id = ? AND role_instance_id = ?";

const UPSERT_COUNTS_SQL =
  "INSERT INTO hub_task_accounting (work_group_id, owner_interventions, elapsed_ms, rework_rounds, post_merge_issues, transcript_unreadable_count, usage_incomplete, updated_at) VALUES (?, ?, ?, ?, 0, 0, 0, ?) ON CONFLICT(work_group_id) DO UPDATE SET owner_interventions = hub_task_accounting.owner_interventions + excluded.owner_interventions, elapsed_ms = hub_task_accounting.elapsed_ms + excluded.elapsed_ms, rework_rounds = hub_task_accounting.rework_rounds + excluded.rework_rounds, updated_at = excluded.updated_at";
const UPSERT_POST_MERGE_ISSUE_SQL =
  "INSERT INTO hub_task_accounting (work_group_id, owner_interventions, elapsed_ms, rework_rounds, post_merge_issues, transcript_unreadable_count, usage_incomplete, updated_at) VALUES (?, 0, 0, 0, 1, 0, 0, ?) ON CONFLICT(work_group_id) DO UPDATE SET post_merge_issues = hub_task_accounting.post_merge_issues + 1, updated_at = excluded.updated_at";
const UPSERT_ACCOUNTING_TOUCH_SQL =
  "INSERT INTO hub_task_accounting (work_group_id, owner_interventions, elapsed_ms, rework_rounds, post_merge_issues, transcript_unreadable_count, usage_incomplete, updated_at) VALUES (?, 0, 0, 0, 0, 0, 0, ?) ON CONFLICT(work_group_id) DO UPDATE SET updated_at = excluded.updated_at";
const UPSERT_ACCOUNTING_UNREADABLE_SQL =
  "INSERT INTO hub_task_accounting (work_group_id, owner_interventions, elapsed_ms, rework_rounds, post_merge_issues, transcript_unreadable_count, usage_incomplete, updated_at) VALUES (?, 0, 0, 0, 0, 1, 1, ?) ON CONFLICT(work_group_id) DO UPDATE SET transcript_unreadable_count = hub_task_accounting.transcript_unreadable_count + 1, usage_incomplete = 1, updated_at = excluded.updated_at";
const UPSERT_CURSOR_SQL =
  "INSERT INTO hub_task_token_cursors (work_group_id, role_instance_id, byte_offset, sync_needed, input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, total_tokens, seen_message_ids_json, parse_error_count, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(work_group_id, role_instance_id) DO UPDATE SET byte_offset = excluded.byte_offset, sync_needed = excluded.sync_needed, input_tokens = excluded.input_tokens, output_tokens = excluded.output_tokens, cache_creation_input_tokens = excluded.cache_creation_input_tokens, cache_read_input_tokens = excluded.cache_read_input_tokens, total_tokens = excluded.total_tokens, seen_message_ids_json = excluded.seen_message_ids_json, parse_error_count = excluded.parse_error_count, updated_at = excluded.updated_at";
const UPSERT_CURSOR_UNREADABLE_SQL =
  "INSERT INTO hub_task_token_cursors (work_group_id, role_instance_id, byte_offset, sync_needed, updated_at) VALUES (?, ?, 0, 0, ?) ON CONFLICT(work_group_id, role_instance_id) DO UPDATE SET sync_needed = 0, updated_at = excluded.updated_at";

function runInTx<T>(db: DatabaseSync, work: () => T): T {
  if (db.isTransaction) {
    db.exec("SAVEPOINT sp_task_acct");
    try {
      const result = work();
      db.exec("RELEASE SAVEPOINT sp_task_acct");
      return result;
    } catch (err: unknown) {
      db.exec("ROLLBACK TO SAVEPOINT sp_task_acct");
      db.exec("RELEASE SAVEPOINT sp_task_acct");
      throw err;
    }
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (err: unknown) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function selectCursor(
  db: DatabaseSync,
  workGroupId: string,
  roleInstanceId: string,
): z.infer<typeof CursorRowSchema> | null {
  const raw = db.prepare(SELECT_CURSOR_SQL).get(workGroupId, roleInstanceId);
  return raw === undefined ? null : CursorRowSchema.parse(raw);
}

function selectAccountingRow(
  db: DatabaseSync,
  workGroupId: string,
): z.infer<typeof TaskAccountingRowSchema> | null {
  const raw = db.prepare(SELECT_ACCOUNTING_SQL).get(workGroupId);
  return raw === undefined ? null : TaskAccountingRowSchema.parse(raw);
}

function persistUnreadableTranscript(
  db: DatabaseSync,
  args: ReadTranscriptDeltaArgs,
  nowIso: string,
): ReadTranscriptDeltaResult {
  return runInTx(db, () => {
    db.prepare(UPSERT_ACCOUNTING_UNREADABLE_SQL).run(args.workGroupId, nowIso);
    db.prepare(UPSERT_CURSOR_UNREADABLE_SQL).run(args.workGroupId, args.roleInstanceId, nowIso);
    const acctRow = TaskAccountingRowSchema.parse(
      db.prepare(SELECT_ACCOUNTING_SQL).get(args.workGroupId),
    );
    const cursorRow = CursorRowSchema.parse(
      db.prepare(SELECT_CURSOR_SQL).get(args.workGroupId, args.roleInstanceId),
    );
    return {
      byteOffset: cursorRow.byte_offset,
      syncNeeded: false,
      parseErrorCount: 0,
      usageIncomplete: acctRow.usage_incomplete === 1,
      transcriptUnreadableCount: acctRow.transcript_unreadable_count,
    };
  });
}

function persistReadableTranscript(
  db: DatabaseSync,
  args: ReadTranscriptDeltaArgs,
  expectedStartOffset: number,
  readOutcome: Extract<FileDeltaReadOutcome, { readonly unreadable: false }>,
  nowIso: string,
): ReadTranscriptDeltaResult {
  return runInTx(db, () => {
    const existing = selectCursor(db, args.workGroupId, args.roleInstanceId);
    if (existing !== null && existing.byte_offset !== expectedStartOffset) {
      const acct = selectAccountingRow(db, args.workGroupId);
      return {
        byteOffset: existing.byte_offset,
        syncNeeded: existing.sync_needed === 1,
        parseErrorCount: 0,
        usageIncomplete: acct !== null && acct.usage_incomplete === 1,
        transcriptUnreadableCount: acct?.transcript_unreadable_count ?? 0,
      };
    }

    const seenIds = new Set<string>(
      existing !== null ? parseJson(existing.seen_message_ids_json, SeenMessageIdsSchema) : [],
    );
    const delta = accumulateLinesUsage(readOutcome.lines, seenIds);
    db.prepare(UPSERT_ACCOUNTING_TOUCH_SQL).run(args.workGroupId, nowIso);
    db.prepare(UPSERT_CURSOR_SQL).run(
      args.workGroupId,
      args.roleInstanceId,
      readOutcome.nextOffset,
      readOutcome.syncNeeded ? 1 : 0,
      (existing?.input_tokens ?? 0) + delta.input,
      (existing?.output_tokens ?? 0) + delta.output,
      (existing?.cache_creation_input_tokens ?? 0) + delta.cacheCreation,
      (existing?.cache_read_input_tokens ?? 0) + delta.cacheRead,
      (existing?.total_tokens ?? 0) + delta.total,
      JSON.stringify([...seenIds]),
      (existing?.parse_error_count ?? 0) + delta.parseErrorCount,
      nowIso,
    );

    const acctRow = TaskAccountingRowSchema.parse(
      db.prepare(SELECT_ACCOUNTING_SQL).get(args.workGroupId),
    );
    return {
      byteOffset: readOutcome.nextOffset,
      syncNeeded: readOutcome.syncNeeded,
      parseErrorCount: delta.parseErrorCount,
      usageIncomplete: acctRow.usage_incomplete === 1,
      transcriptUnreadableCount: acctRow.transcript_unreadable_count,
    };
  });
}

function readTaskAccountingForWorkGroup(
  db: DatabaseSync,
  workGroupId: string,
): TaskAccountingSummary | null {
  const acctRow = selectAccountingRow(db, workGroupId);
  const cursorRows = db
    .prepare(SELECT_CURSORS_FOR_WG_SQL)
    .all(workGroupId)
    .map((raw) => CursorRowSchema.parse(raw));
  if (acctRow === null && cursorRows.length === 0) {
    return null;
  }
  const instances: TaskAccountingInstanceSummary[] = cursorRows.map((row) => ({
    roleInstanceId: row.role_instance_id,
    byteOffset: row.byte_offset,
    totalTokens: row.total_tokens,
  }));
  const totalTokens = instances.reduce((sum, item) => sum + item.totalTokens, 0);
  return {
    workGroupId,
    totalTokens,
    ownerInterventions: acctRow?.owner_interventions ?? 0,
    elapsedMs: acctRow?.elapsed_ms ?? 0,
    reworkRounds: acctRow?.rework_rounds ?? 0,
    postMergeIssues: acctRow?.post_merge_issues ?? 0,
    transcriptUnreadableCount: acctRow?.transcript_unreadable_count ?? 0,
    usageIncomplete: acctRow !== null && acctRow.usage_incomplete === 1,
    instances,
  };
}

export function createSqliteTaskAccounting(
  db: DatabaseSync,
  options?: CreateSqliteTaskAccountingOptions,
): SqliteTaskAccounting {
  const reader = options?.fileSliceReader ?? createLocalFileSliceReader();
  const now = options?.now ?? (() => new Date().toISOString());

  return {
    async readTranscriptDelta(args: ReadTranscriptDeltaArgs): Promise<ReadTranscriptDeltaResult> {
      const initialCursor = selectCursor(db, args.workGroupId, args.roleInstanceId);
      const startOffset = initialCursor?.byte_offset ?? 0;
      const readOutcome = await readFileDeltaSlice(reader, args.filePath, startOffset);
      const nowIso = now();
      if (readOutcome.unreadable) {
        return persistUnreadableTranscript(db, args, nowIso);
      }
      return persistReadableTranscript(db, args, startOffset, readOutcome, nowIso);
    },

    readTaskAccounting(workGroupId: string): TaskAccountingSummary | null {
      return readTaskAccountingForWorkGroup(db, workGroupId);
    },

    recordCounts(workGroupId: string, delta: RecordTaskAccountingCountsDelta): void {
      const parsed = RecordCountsDeltaSchema.parse(delta);
      db.prepare(UPSERT_COUNTS_SQL).run(
        workGroupId,
        parsed.ownerInterventions ?? 0,
        Math.trunc(parsed.elapsedMs ?? 0),
        parsed.reworkRounds ?? 0,
        now(),
      );
    },

    registerPostMergeIssue(workGroupId: string): void {
      db.prepare(UPSERT_POST_MERGE_ISSUE_SQL).run(workGroupId, now());
    },
  };
}
