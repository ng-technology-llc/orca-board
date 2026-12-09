import type { DatabaseSync } from "node:sqlite";
import {
  IsoTimestampSchema,
  ProjectIdSchema,
  SanitizedRepoRelativePathSchema,
  WorkGroupIdSchema,
  parseJson,
  type ProjectId,
  type WorkGroupId,
} from "@orca-board/contract";
import { z } from "zod";

export const MIGRATION_V14_HUB_SCOPE_LOCKS_SQL = `
  CREATE TABLE hub_scope_locks (
    work_group_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    allowed_paths_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('held', 'queued')),
    queue_seq INTEGER NOT NULL,
    requested_at TEXT NOT NULL,
    acquired_at TEXT
  ) STRICT;

  CREATE INDEX idx_hub_scope_locks_project_status_seq
    ON hub_scope_locks(project_id, status, queue_seq);
`;

const HUB_SCOPE_LOCK_STATUSES = ["held", "queued"] as const;
type HubScopeLockStatus = (typeof HUB_SCOPE_LOCK_STATUSES)[number];

export interface StoredHubScopeLock {
  readonly workGroupId: WorkGroupId;
  readonly projectId: ProjectId;
  readonly allowedPaths: readonly string[];
  readonly status: HubScopeLockStatus;
  readonly queueSeq: number;
  readonly requestedAt: string;
  readonly acquiredAt: string | null;
}

export interface RequestScopeLockRecordInput {
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId;
  readonly allowedPaths: readonly string[];
  readonly nowIso: string;
}

export interface RequestScopeLockRecordResult {
  readonly status: HubScopeLockStatus;
  readonly newlyAcquired: boolean;
  readonly lock: StoredHubScopeLock;
}

const ConcretePathsSchema = z.array(SanitizedRepoRelativePathSchema).min(1);
const NextQueueSeqRowSchema = z.object({ next_seq: z.number().int().min(1) });
const ScopeLockRowSchema = z.object({
  work_group_id: WorkGroupIdSchema,
  project_id: ProjectIdSchema,
  allowed_paths_json: z.string(),
  status: z.enum(HUB_SCOPE_LOCK_STATUSES),
  queue_seq: z.number().int().min(1),
  requested_at: IsoTimestampSchema,
  acquired_at: IsoTimestampSchema.nullable(),
});

function mapScopeLockRow(row: z.infer<typeof ScopeLockRowSchema>): StoredHubScopeLock {
  return {
    workGroupId: row.work_group_id,
    projectId: row.project_id,
    allowedPaths: parseJson(row.allowed_paths_json, ConcretePathsSchema),
    status: row.status,
    queueSeq: row.queue_seq,
    requestedAt: row.requested_at,
    acquiredAt: row.acquired_at,
  };
}

function normalizeConcretePaths(paths: readonly string[]): readonly string[] {
  const unique = [...new Set(paths)];
  return ConcretePathsSchema.parse(unique);
}

function hasPathIntersection(
  paths: readonly string[],
  heldPaths: ReadonlySet<string>,
): boolean {
  return paths.some((p) => heldPaths.has(p));
}

/**
 * Persistent scope-lock table and FIFO queue repository (`hub_scope_locks`, #266 3c⑦).
 * Callers run `requestScopeLock` and `releaseAndPromoteScopeLocks` inside the same
 * synchronous transaction as `scope_lock_acquired` event emission.
 */
export class SqliteHubScopeLocksRepo {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  private getByWorkGroupId(workGroupId: WorkGroupId): StoredHubScopeLock | null {
    const row = this.db
      .prepare("SELECT * FROM hub_scope_locks WHERE work_group_id = ?")
      .get(workGroupId);
    return row === undefined ? null : mapScopeLockRow(ScopeLockRowSchema.parse(row));
  }

  private listProjectLocksByStatus(
    projectId: ProjectId,
    status: HubScopeLockStatus,
  ): readonly StoredHubScopeLock[] {
    return this.db
      .prepare(
        "SELECT * FROM hub_scope_locks WHERE project_id = ? AND status = ? ORDER BY queue_seq ASC, work_group_id ASC",
      )
      .all(projectId, status)
      .map((raw) => mapScopeLockRow(ScopeLockRowSchema.parse(raw)));
  }

  private collectHeldPaths(projectId: ProjectId): Set<string> {
    const held = new Set<string>();
    for (const lock of this.listProjectLocksByStatus(projectId, "held")) {
      for (const path of lock.allowedPaths) held.add(path);
    }
    return held;
  }

  listScopeLocks(projectId?: ProjectId): readonly StoredHubScopeLock[] {
    const rows = projectId !== undefined
      ? this.db
          .prepare("SELECT * FROM hub_scope_locks WHERE project_id = ? ORDER BY queue_seq ASC, work_group_id ASC")
          .all(projectId)
      : this.db
          .prepare("SELECT * FROM hub_scope_locks ORDER BY project_id ASC, queue_seq ASC, work_group_id ASC")
          .all();
    return rows.map((raw) => mapScopeLockRow(ScopeLockRowSchema.parse(raw)));
  }

  requestScopeLock(input: RequestScopeLockRecordInput): RequestScopeLockRecordResult {
    const existing = this.getByWorkGroupId(input.workGroupId);
    if (existing !== null) {
      return { status: existing.status, newlyAcquired: false, lock: existing };
    }
    const normalizedPaths = normalizeConcretePaths(input.allowedPaths);
    const heldPaths = this.collectHeldPaths(input.projectId);
    const overlaps = hasPathIntersection(normalizedPaths, heldPaths);
    const status: HubScopeLockStatus = overlaps ? "queued" : "held";
    const acquiredAt = overlaps ? null : input.nowIso;
    const nextSeq = NextQueueSeqRowSchema.parse(
      this.db
        .prepare("SELECT COALESCE(MAX(queue_seq), 0) + 1 AS next_seq FROM hub_scope_locks WHERE project_id = ?")
        .get(input.projectId),
    ).next_seq;
    this.db
      .prepare(
        `INSERT INTO hub_scope_locks (
          work_group_id, project_id, allowed_paths_json, status, queue_seq, requested_at, acquired_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.workGroupId,
        input.projectId,
        JSON.stringify(normalizedPaths),
        status,
        nextSeq,
        input.nowIso,
        acquiredAt,
      );
    const inserted = this.getByWorkGroupId(input.workGroupId);
    if (inserted === null) {
      throw new Error(`Failed to read inserted scope lock for ${input.workGroupId}`);
    }
    return { status, newlyAcquired: status === "held", lock: inserted };
  }

  releaseAndPromoteScopeLocks(params: {
    readonly projectId: ProjectId;
    readonly workGroupId: WorkGroupId;
    readonly nowIso: string;
  }): readonly StoredHubScopeLock[] {
    const deleted = this.db
      .prepare("DELETE FROM hub_scope_locks WHERE work_group_id = ?")
      .run(params.workGroupId);
    if (Number(deleted.changes) === 0) return [];

    const heldPaths = this.collectHeldPaths(params.projectId);
    const queued = this.listProjectLocksByStatus(params.projectId, "queued");
    const promoted: StoredHubScopeLock[] = [];
    for (const candidate of queued) {
      if (hasPathIntersection(candidate.allowedPaths, heldPaths)) continue;
      this.db
        .prepare("UPDATE hub_scope_locks SET status = 'held', acquired_at = ? WHERE work_group_id = ? AND status = 'queued'")
        .run(params.nowIso, candidate.workGroupId);
      for (const path of candidate.allowedPaths) heldPaths.add(path);
      promoted.push({ ...candidate, status: "held", acquiredAt: params.nowIso });
    }
    return promoted;
  }
}
