import type { DatabaseSync } from "node:sqlite";
import type { WorkGroupId } from "@orca-board/contract";
import {
  DecisionRowSchema,
  EarliestDueRowSchema,
  FastLaneTaskRowSchema,
  SealedTestRowSchema,
  TokenSumRowSchema,
  mapDecision,
  mapFastLaneTask,
  mapSealedTest,
  type InsertFastLaneDecisionInput,
  type ReplaceSealedTestsInput,
  type StoredFastLaneDecision,
  type StoredFastLaneTask,
  type StoredSealedAcceptanceTest,
  type UpdateFastLaneTaskMetaInput,
  type UpsertFastLaneTaskInput,
} from "./sqlite-fast-lane-models.ts";

export type {
  InsertFastLaneDecisionInput,
  ReplaceSealedTestsInput,
  SealedAcceptanceTestEntry,
  StoredFastLaneDecision,
  StoredFastLaneTask,
  StoredSealedAcceptanceTest,
  UpdateFastLaneTaskMetaInput,
  UpsertFastLaneTaskInput,
} from "./sqlite-fast-lane-models.ts";

export const MIGRATION_V15_FAST_LANE_TABLES_SQL = `
  CREATE TABLE hub_fast_lane_tasks (
    work_group_id TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    project_id TEXT NOT NULL,
    allowed_paths_json TEXT NOT NULL,
    pinned_verify_sha TEXT,
    action_retry_count INTEGER NOT NULL DEFAULT 0,
    action_next_retry_at TEXT,
    stuck_stage INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (work_group_id, issue_number)
  ) STRICT;

  CREATE INDEX idx_hub_fast_lane_tasks_retry
    ON hub_fast_lane_tasks(action_next_retry_at);

  CREATE TABLE hub_sealed_acceptance_tests (
    work_group_id TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    path TEXT NOT NULL,
    mode TEXT NOT NULL,
    blob_oid TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    sealed_at TEXT NOT NULL,
    PRIMARY KEY (work_group_id, issue_number, path)
  ) STRICT;

  CREATE TABLE hub_fast_lane_decisions (
    decision_id TEXT PRIMARY KEY,
    work_group_id TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    kind TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    commit_sha TEXT,
    verdict TEXT,
    comment_text TEXT,
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE INDEX idx_hub_fast_lane_decisions_wg
    ON hub_fast_lane_decisions(work_group_id, created_at);
`;

export class SqliteFastLaneRepo {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  upsertFastLaneTask(input: UpsertFastLaneTaskInput): StoredFastLaneTask {
    this.db
      .prepare(`INSERT INTO hub_fast_lane_tasks (
        work_group_id, issue_number, project_id, allowed_paths_json, pinned_verify_sha,
        action_retry_count, action_next_retry_at, stuck_stage, started_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(work_group_id, issue_number) DO UPDATE SET
        allowed_paths_json = excluded.allowed_paths_json,
        pinned_verify_sha = excluded.pinned_verify_sha,
        action_retry_count = excluded.action_retry_count,
        action_next_retry_at = excluded.action_next_retry_at,
        stuck_stage = excluded.stuck_stage,
        updated_at = excluded.updated_at`)
      .run(
        input.workGroupId,
        input.issueNumber,
        input.projectId,
        JSON.stringify(input.allowedPaths),
        input.pinnedVerifySha ?? null,
        input.actionRetryCount ?? 0,
        input.actionNextRetryAt ?? null,
        input.stuckStage ?? 0,
        input.startedAt,
        input.updatedAt,
      );
    const row = this.db
      .prepare("SELECT * FROM hub_fast_lane_tasks WHERE work_group_id = ? AND issue_number = ?")
      .get(input.workGroupId, input.issueNumber);
    return mapFastLaneTask(FastLaneTaskRowSchema.parse(row));
  }

  getFastLaneTask(workGroupId: WorkGroupId, issueNumber: number): StoredFastLaneTask | null {
    const row = this.db
      .prepare("SELECT * FROM hub_fast_lane_tasks WHERE work_group_id = ? AND issue_number = ?")
      .get(workGroupId, issueNumber);
    return row === undefined ? null : mapFastLaneTask(FastLaneTaskRowSchema.parse(row));
  }

  listFastLaneTasks(): readonly StoredFastLaneTask[] {
    return this.db
      .prepare("SELECT * FROM hub_fast_lane_tasks ORDER BY work_group_id ASC, issue_number ASC")
      .all()
      .map((raw) => mapFastLaneTask(FastLaneTaskRowSchema.parse(raw)));
  }

  updateFastLaneTaskMeta(input: UpdateFastLaneTaskMetaInput): StoredFastLaneTask | null {
    const existing = this.getFastLaneTask(input.workGroupId, input.issueNumber);
    if (existing === null) return null;
    this.db
      .prepare(`UPDATE hub_fast_lane_tasks
        SET pinned_verify_sha = ?, action_retry_count = ?, action_next_retry_at = ?, stuck_stage = ?, updated_at = ?
        WHERE work_group_id = ? AND issue_number = ?`)
      .run(
        input.pinnedVerifySha !== undefined ? input.pinnedVerifySha : existing.pinnedVerifySha,
        input.actionRetryCount ?? existing.actionRetryCount,
        input.actionNextRetryAt !== undefined ? input.actionNextRetryAt : existing.actionNextRetryAt,
        input.stuckStage ?? existing.stuckStage,
        input.updatedAt,
        input.workGroupId,
        input.issueNumber,
      );
    return this.getFastLaneTask(input.workGroupId, input.issueNumber);
  }

  getEarliestActionRetryIso(): string | null {
    const row = this.db
      .prepare("SELECT MIN(action_next_retry_at) AS due_at FROM hub_fast_lane_tasks WHERE action_next_retry_at IS NOT NULL")
      .get();
    return row === undefined ? null : EarliestDueRowSchema.parse(row).due_at;
  }

  replaceSealedAcceptanceTests(input: ReplaceSealedTestsInput): readonly StoredSealedAcceptanceTest[] {
    this.db
      .prepare("DELETE FROM hub_sealed_acceptance_tests WHERE work_group_id = ? AND issue_number = ?")
      .run(input.workGroupId, input.issueNumber);
    const insert = this.db.prepare(`INSERT INTO hub_sealed_acceptance_tests (
      work_group_id, issue_number, path, mode, blob_oid, sha256, sealed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const entry of input.entries) {
      insert.run(input.workGroupId, input.issueNumber, entry.path, entry.mode, entry.blobOid, entry.sha256, input.sealedAt);
    }
    return this.listSealedAcceptanceTests(input.workGroupId, input.issueNumber);
  }

  listSealedAcceptanceTests(workGroupId: WorkGroupId, issueNumber: number): readonly StoredSealedAcceptanceTest[] {
    return this.db
      .prepare("SELECT * FROM hub_sealed_acceptance_tests WHERE work_group_id = ? AND issue_number = ? ORDER BY path ASC")
      .all(workGroupId, issueNumber)
      .map((raw) => mapSealedTest(SealedTestRowSchema.parse(raw)));
  }

  insertFastLaneDecision(input: InsertFastLaneDecisionInput): StoredFastLaneDecision {
    this.db
      .prepare(`INSERT INTO hub_fast_lane_decisions (
        decision_id, work_group_id, issue_number, kind, actor_role, commit_sha, verdict, comment_text, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        input.decisionId,
        input.workGroupId,
        input.issueNumber,
        input.kind,
        input.actorRole,
        input.commitSha,
        input.verdict,
        input.commentText,
        input.createdAt,
      );
    const row = this.db
      .prepare("SELECT * FROM hub_fast_lane_decisions WHERE decision_id = ?")
      .get(input.decisionId);
    return mapDecision(DecisionRowSchema.parse(row));
  }

  listFastLaneDecisions(workGroupId: WorkGroupId): readonly StoredFastLaneDecision[] {
    return this.db
      .prepare("SELECT * FROM hub_fast_lane_decisions WHERE work_group_id = ? ORDER BY created_at ASC, decision_id ASC")
      .all(workGroupId)
      .map((raw) => mapDecision(DecisionRowSchema.parse(raw)));
  }

  getWorkGroupTotalTokens(workGroupId: WorkGroupId): number {
    const row = this.db
      .prepare("SELECT COALESCE(SUM(total_tokens), 0) AS total FROM hub_task_token_cursors WHERE work_group_id = ?")
      .get(workGroupId);
    return row === undefined ? 0 : TokenSumRowSchema.parse(row).total;
  }
}
