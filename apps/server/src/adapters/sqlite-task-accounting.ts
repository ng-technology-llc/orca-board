import type { DatabaseSync } from "node:sqlite";
import {
  AgentIdSchema,
  ProjectIdSchema,
  RoleKindSchema,
  RoleTokenUsageBreakdownSchema,
  TaskAccountingOutcomeSchema,
  WorkGroupIdSchema,
  WorkGroupTrackSchema,
  parseJson,
  type AgentId,
  type PostMergeIssueRecord,
  type ProjectId,
  type RoleKind,
  type RoleTokenUsageBreakdown,
  type TaskAccountingOutcome,
  type TaskAccountingRecord,
  type WorkGroupId,
  type WorkGroupTrack,
} from "@orca-board/contract";
import { z } from "zod";

export interface StoredTokenCursor {
  readonly workGroupId: WorkGroupId;
  readonly agentId: AgentId;
  readonly role: RoleKind;
  readonly byteOffset: number;
  readonly seenMessageIds: readonly string[];
  readonly lastRawLength: number;
  readonly updatedAt: string;
}

export interface InitTaskAccountingInput {
  readonly workGroupId: WorkGroupId;
  readonly projectId: ProjectId;
  readonly issueNumber: number;
  readonly track: WorkGroupTrack;
  readonly budgetLimitTokens: number;
  readonly startedAt: string;
}

export interface UpdateTaskTokenTotalsInput {
  readonly workGroupId: WorkGroupId;
  readonly inputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly outputTokens: number;
  readonly effectiveTokens: number;
  readonly estimatedTokens: number;
  readonly byRole: readonly RoleTokenUsageBreakdown[];
  readonly updatedAt: string;
}

export interface TaskAccountingStoragePort {
  initTask(input: InitTaskAccountingInput): TaskAccountingRecord;
  getTask(workGroupId: WorkGroupId): TaskAccountingRecord | null;
  listTasks(filter?: {
    readonly projectId?: ProjectId;
    readonly track?: WorkGroupTrack;
    readonly outcome?: TaskAccountingOutcome;
    readonly limit?: number;
  }): readonly TaskAccountingRecord[];
  updateTokenTotals(input: UpdateTaskTokenTotalsInput): TaskAccountingRecord | null;
  incrementReworkRounds(workGroupId: WorkGroupId, updatedAt: string): number;
  recordOwnerIntervention(params: {
    readonly interventionId: string;
    readonly workGroupId: WorkGroupId;
    readonly kind: string;
    readonly detail: string;
    readonly recordedAt: string;
  }): boolean;
  setTaskOutcome(params: {
    readonly workGroupId: WorkGroupId;
    readonly outcome: TaskAccountingOutcome;
    readonly completedAt: string | null;
    readonly durationMs: number;
    readonly updatedAt: string;
  }): TaskAccountingRecord | null;
  appendPostMergeIssue(params: {
    readonly recordId: string;
    readonly workGroupId: WorkGroupId;
    readonly linkedIssueNumber: number | null;
    readonly summary: string;
    readonly recordedAt: string;
  }): { readonly record: PostMergeIssueRecord; readonly postMergeIssueCount: number } | null;
  getTokenCursor(workGroupId: WorkGroupId, agentId: AgentId): StoredTokenCursor | null;
  upsertTokenCursor(cursor: StoredTokenCursor): void;
}

const RoleBreakdownListSchema = z.array(RoleTokenUsageBreakdownSchema);
const StringListSchema = z.array(z.string());

const TaskAccountingRowSchema = z.object({
  work_group_id: WorkGroupIdSchema,
  project_id: ProjectIdSchema,
  issue_number: z.number().int().min(1),
  track: WorkGroupTrackSchema,
  outcome: TaskAccountingOutcomeSchema,
  started_at: z.string(),
  completed_at: z.string().nullable(),
  duration_ms: z.number().int().nonnegative(),
  input_tokens: z.number().int().nonnegative(),
  cache_creation_tokens: z.number().int().nonnegative(),
  cache_read_tokens: z.number().int().nonnegative(),
  output_tokens: z.number().int().nonnegative(),
  effective_tokens: z.number().int().nonnegative(),
  estimated_tokens: z.number().int().nonnegative(),
  budget_limit_tokens: z.number().int().min(1),
  role_token_breakdown_json: z.string(),
  owner_intervention_count: z.number().int().nonnegative(),
  rework_rounds: z.number().int().nonnegative(),
  post_merge_issue_count: z.number().int().nonnegative(),
  updated_at: z.string(),
});

const PostMergeIssueRowSchema = z.object({
  record_id: z.string(),
  linked_issue_number: z.number().int().min(1).nullable(),
  summary: z.string(),
  recorded_at: z.string(),
});

const TokenCursorRowSchema = z.object({
  work_group_id: WorkGroupIdSchema,
  agent_id: AgentIdSchema,
  role: RoleKindSchema,
  byte_offset: z.number().int().nonnegative(),
  seen_message_ids_json: z.string(),
  last_raw_length: z.number().int().nonnegative(),
  updated_at: z.string(),
});

const CountRowSchema = z.object({ cnt: z.number().int().nonnegative() });

const INSERT_TASK_SQL = `INSERT OR IGNORE INTO hub_task_accounting (
  work_group_id, project_id, issue_number, track, outcome, started_at, completed_at, duration_ms,
  input_tokens, cache_creation_tokens, cache_read_tokens, output_tokens, effective_tokens, estimated_tokens,
  budget_limit_tokens, role_token_breakdown_json, owner_intervention_count, rework_rounds, post_merge_issue_count, updated_at
) VALUES (?, ?, ?, ?, 'in_progress', ?, NULL, 0, 0, 0, 0, 0, 0, 0, ?, '[]', 0, 0, 0, ?)`;
const SELECT_TASK_SQL = "SELECT * FROM hub_task_accounting WHERE work_group_id = ?";
const SELECT_ALL_TASKS_SQL = "SELECT * FROM hub_task_accounting ORDER BY started_at DESC, work_group_id DESC LIMIT ?";
const SELECT_PROJ_TASKS_SQL = "SELECT * FROM hub_task_accounting WHERE project_id = ? ORDER BY started_at DESC, work_group_id DESC LIMIT ?";
const UPDATE_TOKENS_SQL = `UPDATE hub_task_accounting SET
  input_tokens = ?, cache_creation_tokens = ?, cache_read_tokens = ?, output_tokens = ?,
  effective_tokens = ?, estimated_tokens = ?, role_token_breakdown_json = ?, updated_at = ?
  WHERE work_group_id = ?`;
const INC_REWORK_SQL = "UPDATE hub_task_accounting SET rework_rounds = rework_rounds + 1, updated_at = ? WHERE work_group_id = ?";
const SELECT_REWORK_SQL = "SELECT rework_rounds AS cnt FROM hub_task_accounting WHERE work_group_id = ?";
const INSERT_INTERVENTION_SQL = "INSERT OR IGNORE INTO hub_task_interventions (intervention_id, work_group_id, kind, detail, recorded_at) VALUES (?, ?, ?, ?, ?)";
const INC_INTERVENTION_SQL = "UPDATE hub_task_accounting SET owner_intervention_count = owner_intervention_count + 1, updated_at = ? WHERE work_group_id = ?";
const UPDATE_OUTCOME_SQL = "UPDATE hub_task_accounting SET outcome = ?, completed_at = ?, duration_ms = ?, updated_at = ? WHERE work_group_id = ?";
const INSERT_POST_MERGE_SQL = "INSERT INTO hub_post_merge_issues (record_id, work_group_id, linked_issue_number, summary, recorded_at) VALUES (?, ?, ?, ?, ?)";
const INC_POST_MERGE_SQL = "UPDATE hub_task_accounting SET post_merge_issue_count = post_merge_issue_count + 1, updated_at = ? WHERE work_group_id = ?";
const SELECT_POST_MERGE_CNT_SQL = "SELECT post_merge_issue_count AS cnt FROM hub_task_accounting WHERE work_group_id = ?";
const SELECT_POST_MERGE_ROWS_SQL = "SELECT record_id, linked_issue_number, summary, recorded_at FROM hub_post_merge_issues WHERE work_group_id = ? ORDER BY recorded_at ASC, record_id ASC";
const SELECT_CURSOR_SQL = "SELECT * FROM hub_task_token_cursors WHERE work_group_id = ? AND agent_id = ?";
const UPSERT_CURSOR_SQL = `INSERT INTO hub_task_token_cursors (
  work_group_id, agent_id, role, byte_offset, seen_message_ids_json, last_raw_length, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(work_group_id, agent_id) DO UPDATE SET
  role = excluded.role, byte_offset = excluded.byte_offset,
  seen_message_ids_json = excluded.seen_message_ids_json, last_raw_length = excluded.last_raw_length, updated_at = excluded.updated_at`;

export class SqliteTaskAccountingRepo implements TaskAccountingStoragePort {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  private mapRow(row: z.infer<typeof TaskAccountingRowSchema>): TaskAccountingRecord {
    const issues = this.db
      .prepare(SELECT_POST_MERGE_ROWS_SQL)
      .all(row.work_group_id)
      .map((raw) => {
        const p = PostMergeIssueRowSchema.parse(raw);
        return { recordId: p.record_id, linkedIssueNumber: p.linked_issue_number, summary: p.summary, recordedAt: p.recorded_at };
      });
    return {
      workGroupId: row.work_group_id, projectId: row.project_id, issueNumber: row.issue_number,
      track: row.track, outcome: row.outcome, startedAt: row.started_at, completedAt: row.completed_at,
      durationMs: row.duration_ms,
      tokenLedger: {
        inputTokens: row.input_tokens, cacheCreationInputTokens: row.cache_creation_tokens,
        cacheReadInputTokens: row.cache_read_tokens, outputTokens: row.output_tokens,
        effectiveTokens: row.effective_tokens, estimatedTokens: row.estimated_tokens,
        budgetLimitTokens: row.budget_limit_tokens,
        budgetExceeded: row.effective_tokens > row.budget_limit_tokens,
        byRole: parseJson(row.role_token_breakdown_json, RoleBreakdownListSchema),
      },
      ownerInterventionCount: row.owner_intervention_count, reworkRounds: row.rework_rounds,
      postMergeIssueCount: row.post_merge_issue_count, postMergeIssues: issues, updatedAt: row.updated_at,
    };
  }

  initTask(input: InitTaskAccountingInput): TaskAccountingRecord {
    this.db.prepare(INSERT_TASK_SQL).run(
      input.workGroupId, input.projectId, input.issueNumber, input.track,
      input.startedAt, input.budgetLimitTokens, input.startedAt,
    );
    const saved = this.getTask(input.workGroupId);
    if (saved === null) throw new Error(`Failed to initialize task accounting ${input.workGroupId}`);
    return saved;
  }

  getTask(workGroupId: WorkGroupId): TaskAccountingRecord | null {
    const row = this.db.prepare(SELECT_TASK_SQL).get(workGroupId);
    return row === undefined ? null : this.mapRow(TaskAccountingRowSchema.parse(row));
  }

  listTasks(filter?: {
    readonly projectId?: ProjectId;
    readonly track?: WorkGroupTrack;
    readonly outcome?: TaskAccountingOutcome;
    readonly limit?: number;
  }): readonly TaskAccountingRecord[] {
    const limit = filter?.limit ?? 100;
    const rows = filter?.projectId !== undefined
      ? this.db.prepare(SELECT_PROJ_TASKS_SQL).all(filter.projectId, limit)
      : this.db.prepare(SELECT_ALL_TASKS_SQL).all(limit);
    const records = rows.map((raw) => this.mapRow(TaskAccountingRowSchema.parse(raw)));
    return records.filter((rec) => {
      if (filter?.track !== undefined && rec.track !== filter.track) return false;
      if (filter?.outcome !== undefined && rec.outcome !== filter.outcome) return false;
      return true;
    });
  }

  updateTokenTotals(input: UpdateTaskTokenTotalsInput): TaskAccountingRecord | null {
    const res = this.db.prepare(UPDATE_TOKENS_SQL).run(
      input.inputTokens, input.cacheCreationInputTokens, input.cacheReadInputTokens, input.outputTokens,
      input.effectiveTokens, input.estimatedTokens, JSON.stringify(input.byRole), input.updatedAt, input.workGroupId,
    );
    return Number(res.changes) === 0 ? null : this.getTask(input.workGroupId);
  }

  incrementReworkRounds(workGroupId: WorkGroupId, updatedAt: string): number {
    this.db.prepare(INC_REWORK_SQL).run(updatedAt, workGroupId);
    const row = this.db.prepare(SELECT_REWORK_SQL).get(workGroupId);
    return row === undefined ? 0 : CountRowSchema.parse(row).cnt;
  }

  recordOwnerIntervention(params: {
    readonly interventionId: string;
    readonly workGroupId: WorkGroupId;
    readonly kind: string;
    readonly detail: string;
    readonly recordedAt: string;
  }): boolean {
    const res = this.db.prepare(INSERT_INTERVENTION_SQL).run(
      params.interventionId, params.workGroupId, params.kind, params.detail, params.recordedAt,
    );
    if (Number(res.changes) !== 1) return false;
    this.db.prepare(INC_INTERVENTION_SQL).run(params.recordedAt, params.workGroupId);
    return true;
  }

  setTaskOutcome(params: {
    readonly workGroupId: WorkGroupId;
    readonly outcome: TaskAccountingOutcome;
    readonly completedAt: string | null;
    readonly durationMs: number;
    readonly updatedAt: string;
  }): TaskAccountingRecord | null {
    const res = this.db.prepare(UPDATE_OUTCOME_SQL).run(
      params.outcome, params.completedAt, Math.max(0, Math.round(params.durationMs)), params.updatedAt, params.workGroupId,
    );
    return Number(res.changes) === 0 ? null : this.getTask(params.workGroupId);
  }

  appendPostMergeIssue(params: {
    readonly recordId: string;
    readonly workGroupId: WorkGroupId;
    readonly linkedIssueNumber: number | null;
    readonly summary: string;
    readonly recordedAt: string;
  }): { readonly record: PostMergeIssueRecord; readonly postMergeIssueCount: number } | null {
    const existing = this.getTask(params.workGroupId);
    if (existing === null) return null;
    this.db.prepare(INSERT_POST_MERGE_SQL).run(
      params.recordId, params.workGroupId, params.linkedIssueNumber, params.summary, params.recordedAt,
    );
    this.db.prepare(INC_POST_MERGE_SQL).run(params.recordedAt, params.workGroupId);
    const cnt = CountRowSchema.parse(this.db.prepare(SELECT_POST_MERGE_CNT_SQL).get(params.workGroupId)).cnt;
    return {
      record: {
        recordId: params.recordId, linkedIssueNumber: params.linkedIssueNumber,
        summary: params.summary, recordedAt: params.recordedAt,
      },
      postMergeIssueCount: cnt,
    };
  }

  getTokenCursor(workGroupId: WorkGroupId, agentId: AgentId): StoredTokenCursor | null {
    const row = this.db.prepare(SELECT_CURSOR_SQL).get(workGroupId, agentId);
    if (row === undefined) return null;
    const p = TokenCursorRowSchema.parse(row);
    return {
      workGroupId: p.work_group_id, agentId: p.agent_id, role: p.role,
      byteOffset: p.byte_offset, seenMessageIds: parseJson(p.seen_message_ids_json, StringListSchema),
      lastRawLength: p.last_raw_length, updatedAt: p.updated_at,
    };
  }

  upsertTokenCursor(cursor: StoredTokenCursor): void {
    this.db.prepare(UPSERT_CURSOR_SQL).run(
      cursor.workGroupId, cursor.agentId, cursor.role, cursor.byteOffset,
      JSON.stringify(cursor.seenMessageIds), cursor.lastRawLength, cursor.updatedAt,
    );
  }
}
