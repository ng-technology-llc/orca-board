import type { DatabaseSync } from "node:sqlite";
import {
  AgentIdSchema,
  IsoTimestampSchema,
  TerminalIdSchema,
  WorkGroupIdSchema,
  type AgentId,
  type TerminalId,
  type WorkGroupId,
} from "@orca-board/contract";
import { z } from "zod";

export const MIGRATION_V11_ROLE_SLOT_GENERATIONS_SQL = `
  ALTER TABLE hub_roles ADD COLUMN instance_generation INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE hub_roles ADD COLUMN spawn_reason TEXT NOT NULL DEFAULT 'initial';
  ALTER TABLE hub_roles ADD COLUMN allow_unisolated_fallback INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE hub_roles ADD COLUMN waiting_since TEXT;
  ALTER TABLE hub_roles ADD COLUMN wait_warned_at TEXT;

  CREATE TABLE hub_retiring_role_instances (
    role_instance_id TEXT PRIMARY KEY,
    agent_id TEXT,
    terminal_id TEXT,
    role_slot_key TEXT NOT NULL,
    work_group_id TEXT,
    stop_reason TEXT NOT NULL,
    stop_completed INTEGER NOT NULL DEFAULT 0,
    token_sync_done INTEGER NOT NULL DEFAULT 0,
    retry_count INTEGER NOT NULL DEFAULT 0,
    next_retry_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;

  CREATE INDEX idx_hub_retiring_slot_pending
    ON hub_retiring_role_instances(role_slot_key, stop_completed);
  CREATE INDEX idx_hub_retiring_retry
    ON hub_retiring_role_instances(stop_completed, next_retry_at);
`;

export const MIGRATION_V15_RETIRING_TRANSCRIPT_SQL = `
  ALTER TABLE hub_retiring_role_instances ADD COLUMN transcript_file_path TEXT;
  ALTER TABLE hub_retiring_role_instances ADD COLUMN token_sync_retry_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE hub_retiring_role_instances ADD COLUMN token_sync_next_retry_at TEXT;

  CREATE INDEX idx_hub_retiring_token_sync
    ON hub_retiring_role_instances(stop_completed, token_sync_done, token_sync_next_retry_at);
`;

export interface InsertRetiringRoleInstanceInput {
  readonly roleInstanceId: string;
  readonly agentId: AgentId | null;
  readonly terminalId: TerminalId | null;
  readonly roleSlotKey: string;
  readonly workGroupId: WorkGroupId | null;
  readonly stopReason: string;
  readonly stopCompleted?: boolean;
  readonly tokenSyncDone?: boolean;
  readonly retryCount?: number;
  readonly nextRetryAt?: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StoredRetiringRoleInstance {
  readonly roleInstanceId: string;
  readonly agentId: AgentId | null;
  readonly terminalId: TerminalId | null;
  readonly roleSlotKey: string;
  readonly workGroupId: WorkGroupId | null;
  readonly stopReason: string;
  readonly stopCompleted: boolean;
  readonly tokenSyncDone: boolean;
  readonly retryCount: number;
  readonly nextRetryAt: string | null;
  readonly transcriptFilePath: string | null;
  readonly tokenSyncRetryCount: number;
  readonly tokenSyncNextRetryAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const RetiringRowSchema = z.object({
  role_instance_id: z.string().min(1),
  agent_id: AgentIdSchema.nullable(),
  terminal_id: TerminalIdSchema.nullable(),
  role_slot_key: z.string().min(1),
  work_group_id: WorkGroupIdSchema.nullable(),
  stop_reason: z.string().min(1),
  stop_completed: z.number().int().min(0).max(1),
  token_sync_done: z.number().int().min(0).max(1),
  retry_count: z.number().int().nonnegative(),
  next_retry_at: IsoTimestampSchema.nullable(),
  transcript_file_path: z.string().nullable().default(null),
  token_sync_retry_count: z.number().int().nonnegative().default(0),
  token_sync_next_retry_at: IsoTimestampSchema.nullable().default(null),
  created_at: IsoTimestampSchema,
  updated_at: IsoTimestampSchema,
});

const EarliestRetryRowSchema = z.object({
  due_at: IsoTimestampSchema.nullable(),
});

const RoleInstanceIdRowSchema = z.object({
  role_instance_id: z.string().min(1),
});

function mapRetiringRow(r: z.infer<typeof RetiringRowSchema>): StoredRetiringRoleInstance {
  return {
    roleInstanceId: r.role_instance_id,
    agentId: r.agent_id,
    terminalId: r.terminal_id,
    roleSlotKey: r.role_slot_key,
    workGroupId: r.work_group_id,
    stopReason: r.stop_reason,
    stopCompleted: r.stop_completed === 1,
    tokenSyncDone: r.token_sync_done === 1,
    retryCount: r.retry_count,
    nextRetryAt: r.next_retry_at,
    transcriptFilePath: r.transcript_file_path,
    tokenSyncRetryCount: r.token_sync_retry_count,
    tokenSyncNextRetryAt: r.token_sync_next_retry_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const INSERT_RETIRING_SQL = `INSERT INTO hub_retiring_role_instances (
  role_instance_id, agent_id, terminal_id, role_slot_key, work_group_id,
  stop_reason, stop_completed, token_sync_done, retry_count, next_retry_at, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(role_instance_id) DO UPDATE SET
  agent_id = excluded.agent_id, terminal_id = excluded.terminal_id,
  role_slot_key = excluded.role_slot_key, work_group_id = excluded.work_group_id,
  stop_reason = excluded.stop_reason, updated_at = excluded.updated_at`;

export class SqliteHubRetiringRepo {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  insertRetiringRoleInstance(input: InsertRetiringRoleInstanceInput): StoredRetiringRoleInstance {
    this.db.prepare(INSERT_RETIRING_SQL).run(
      input.roleInstanceId,
      input.agentId,
      input.terminalId,
      input.roleSlotKey,
      input.workGroupId,
      input.stopReason,
      input.stopCompleted === true ? 1 : 0,
      input.tokenSyncDone === true ? 1 : 0,
      input.retryCount ?? 0,
      input.nextRetryAt ?? null,
      input.createdAt,
      input.updatedAt,
    );
    const row = this.db
      .prepare("SELECT * FROM hub_retiring_role_instances WHERE role_instance_id = ?")
      .get(input.roleInstanceId);
    return mapRetiringRow(RetiringRowSchema.parse(row));
  }

  listPendingRetiringRoleInstances(roleSlotKey?: string): readonly StoredRetiringRoleInstance[] {
    const rows = roleSlotKey !== undefined
      ? this.db
          .prepare("SELECT * FROM hub_retiring_role_instances WHERE role_slot_key = ? AND stop_completed = 0 ORDER BY created_at ASC, role_instance_id ASC")
          .all(roleSlotKey)
      : this.db
          .prepare("SELECT * FROM hub_retiring_role_instances WHERE stop_completed = 0 ORDER BY created_at ASC, role_instance_id ASC")
          .all();
    return rows.map((raw) => mapRetiringRow(RetiringRowSchema.parse(raw)));
  }

  listRetiringRoleInstancesForSlot(roleSlotKey: string): readonly StoredRetiringRoleInstance[] {
    return this.db
      .prepare("SELECT * FROM hub_retiring_role_instances WHERE role_slot_key = ? ORDER BY created_at ASC, role_instance_id ASC")
      .all(roleSlotKey)
      .map((raw) => mapRetiringRow(RetiringRowSchema.parse(raw)));
  }

  markRetiringStopCompleted(roleInstanceId: string, nowIso: string): boolean {
    const res = this.db
      .prepare("UPDATE hub_retiring_role_instances SET stop_completed = 1, next_retry_at = NULL, updated_at = ? WHERE role_instance_id = ? AND stop_completed = 0")
      .run(nowIso, roleInstanceId);
    return Number(res.changes) === 1;
  }

  recordRetiringStopRetry(
    roleInstanceId: string,
    retryCount: number,
    nextRetryAt: string | null,
    nowIso: string,
  ): boolean {
    const res = this.db
      .prepare("UPDATE hub_retiring_role_instances SET retry_count = ?, next_retry_at = ?, updated_at = ? WHERE role_instance_id = ? AND stop_completed = 0")
      .run(retryCount, nextRetryAt, nowIso, roleInstanceId);
    return Number(res.changes) === 1;
  }

  setRetiringTranscriptFilePath(
    roleInstanceId: string,
    transcriptFilePath: string,
    nowIso: string,
  ): boolean {
    const res = this.db
      .prepare("UPDATE hub_retiring_role_instances SET transcript_file_path = ?, updated_at = ? WHERE role_instance_id = ?")
      .run(transcriptFilePath, nowIso, roleInstanceId);
    return Number(res.changes) === 1;
  }

  listRetiringNeedingTokenSync(): readonly StoredRetiringRoleInstance[] {
    return this.db
      .prepare("SELECT * FROM hub_retiring_role_instances WHERE stop_completed = 1 AND token_sync_done = 0 ORDER BY created_at ASC, role_instance_id ASC")
      .all()
      .map((raw) => mapRetiringRow(RetiringRowSchema.parse(raw)));
  }

  markRetiringTokenSyncDone(roleInstanceId: string, nowIso: string): boolean {
    const res = this.db
      .prepare("UPDATE hub_retiring_role_instances SET token_sync_done = 1, token_sync_next_retry_at = NULL, updated_at = ? WHERE role_instance_id = ? AND token_sync_done = 0")
      .run(nowIso, roleInstanceId);
    return Number(res.changes) === 1;
  }

  recordRetiringTokenSyncRetry(
    roleInstanceId: string,
    retryCount: number,
    nextRetryAt: string | null,
    nowIso: string,
  ): boolean {
    const res = this.db
      .prepare("UPDATE hub_retiring_role_instances SET token_sync_retry_count = ?, token_sync_next_retry_at = ?, updated_at = ? WHERE role_instance_id = ? AND token_sync_done = 0")
      .run(retryCount, nextRetryAt, nowIso, roleInstanceId);
    return Number(res.changes) === 1;
  }

  getEarliestPendingRetryIso(): string | null {
    const stopRow = this.db
      .prepare("SELECT MIN(next_retry_at) AS due_at FROM hub_retiring_role_instances WHERE stop_completed = 0 AND next_retry_at IS NOT NULL")
      .get();
    const syncRow = this.db
      .prepare("SELECT MIN(token_sync_next_retry_at) AS due_at FROM hub_retiring_role_instances WHERE stop_completed = 1 AND token_sync_done = 0 AND token_sync_next_retry_at IS NOT NULL")
      .get();
    const stopDue = stopRow === undefined ? null : EarliestRetryRowSchema.parse(stopRow).due_at;
    const syncDue = syncRow === undefined ? null : EarliestRetryRowSchema.parse(syncRow).due_at;
    if (stopDue === null) return syncDue;
    if (syncDue === null) return stopDue;
    return Date.parse(syncDue) < Date.parse(stopDue) ? syncDue : stopDue;
  }

  findRoleInstanceIdByAgentId(agentId: AgentId): string | null {
    const row = this.db
      .prepare("SELECT role_instance_id FROM hub_role_instances WHERE agent_id = ? ORDER BY started_at DESC LIMIT 1")
      .get(agentId);
    return row === undefined ? null : RoleInstanceIdRowSchema.parse(row).role_instance_id;
  }
}
