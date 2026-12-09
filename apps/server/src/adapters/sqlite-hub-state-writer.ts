import type { DatabaseSync } from "node:sqlite";
import type { ProjectId, WorkGroupId } from "@orca-board/contract";
import {
  LiaisonRowSchema,
  SubTaskRowSchema,
  WorkGroupRowSchema,
  mapLiaisonRow,
  mapSubTaskRow,
  mapWorkGroupRow,
} from "./sqlite-hub-mappers.ts";
import type {
  StoredLiaison,
  StoredSubTask,
  StoredWorkGroup,
  UpsertLiaisonInput,
  UpsertSubTaskInput,
  UpsertWorkGroupInput,
} from "./sqlite-hub-models.ts";
import type { SqliteHubTxRunner } from "./sqlite-hub-tx.ts";

const INSERT_WG_IGNORE_SQL = `INSERT OR IGNORE INTO hub_work_groups (
  work_group_id, project_id, issue_number, track, state, state_epoch, pre_halt_state, queue_halted, halted_reason, archived_at, budget_limit_tokens, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const UPDATE_WG_SQL = `INSERT INTO hub_work_groups (
  work_group_id, project_id, issue_number, track, state, state_epoch, pre_halt_state, queue_halted, halted_reason, archived_at, budget_limit_tokens, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(work_group_id) DO UPDATE SET
  track = excluded.track, state = excluded.state, state_epoch = excluded.state_epoch, pre_halt_state = excluded.pre_halt_state,
  queue_halted = excluded.queue_halted, halted_reason = excluded.halted_reason,
  archived_at = excluded.archived_at, budget_limit_tokens = excluded.budget_limit_tokens, updated_at = excluded.updated_at`;

const INSERT_ST_IGNORE_SQL = `INSERT OR IGNORE INTO hub_sub_tasks (
  work_group_id, issue_number, project_id, state, state_epoch, pre_halt_state, pr_number, head_sha, desired_action, approved_commit_sha, halted_reason, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const UPDATE_ST_SQL = `INSERT INTO hub_sub_tasks (
  work_group_id, issue_number, project_id, state, state_epoch, pre_halt_state, pr_number, head_sha, desired_action, approved_commit_sha, halted_reason, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(work_group_id, issue_number) DO UPDATE SET
  state = excluded.state, state_epoch = excluded.state_epoch, pre_halt_state = excluded.pre_halt_state, pr_number = excluded.pr_number,
  head_sha = excluded.head_sha, desired_action = excluded.desired_action, approved_commit_sha = excluded.approved_commit_sha,
  halted_reason = excluded.halted_reason, updated_at = excluded.updated_at`;

const INSERT_LIAISON_IGNORE_SQL = `INSERT OR IGNORE INTO hub_liaisons (
  project_id, state, state_epoch, pre_halt_state, queue_halted, halted_reason, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?)`;

const SAVE_LIAISON_SQL = `INSERT INTO hub_liaisons (
  project_id, state, state_epoch, pre_halt_state, queue_halted, halted_reason, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(project_id) DO UPDATE SET
  state = excluded.state, state_epoch = excluded.state_epoch, pre_halt_state = excluded.pre_halt_state, queue_halted = excluded.queue_halted,
  halted_reason = excluded.halted_reason, updated_at = excluded.updated_at`;

export class HubEntityAlreadyExistsError extends Error {
  readonly entityKind: "work_group" | "sub_task";
  readonly entityKey: string;

  constructor(entityKind: "work_group" | "sub_task", entityKey: string) {
    super(`Hub ${entityKind} "${entityKey}" already exists`);
    this.name = "HubEntityAlreadyExistsError";
    this.entityKind = entityKind;
    this.entityKey = entityKey;
  }
}

export interface HubStateWritePort {
  runSyncTx<T>(work: () => T): T;
  updateWorkGroup(wg: UpsertWorkGroupInput): StoredWorkGroup;
  setWorkGroupQueueHalted(
    workGroupId: WorkGroupId,
    halted: boolean,
    reason: string | null,
    nowIso: string,
  ): void;
  updateSubTask(st: UpsertSubTaskInput): StoredSubTask;
  saveLiaison(liaison: UpsertLiaisonInput): StoredLiaison;
  setLiaisonQueueHalted(
    projectId: ProjectId,
    halted: boolean,
    reason: string | null,
    nowIso: string,
  ): void;
}

function readWorkGroupRequired(db: DatabaseSync, workGroupId: WorkGroupId): StoredWorkGroup {
  return mapWorkGroupRow(WorkGroupRowSchema.parse(db.prepare("SELECT * FROM hub_work_groups WHERE work_group_id = ?").get(workGroupId)));
}

function readSubTaskRequired(db: DatabaseSync, workGroupId: WorkGroupId, issueNumber: number): StoredSubTask {
  return mapSubTaskRow(SubTaskRowSchema.parse(db.prepare("SELECT * FROM hub_sub_tasks WHERE work_group_id = ? AND issue_number = ?").get(workGroupId, issueNumber)));
}

function readLiaisonRequired(db: DatabaseSync, projectId: ProjectId): StoredLiaison {
  return mapLiaisonRow(LiaisonRowSchema.parse(db.prepare("SELECT * FROM hub_liaisons WHERE project_id = ?").get(projectId)));
}

function wgSqlArgs(
  wg: UpsertWorkGroupInput,
  epoch: number,
  budgetLimitTokens: number | null,
): readonly (string | number | null)[] {
  return [
    wg.workGroupId, wg.projectId, wg.issueNumber, wg.track, wg.state, epoch,
    wg.preHaltState, wg.queueHalted ? 1 : 0, wg.haltedReason, wg.archivedAt, budgetLimitTokens, wg.updatedAt,
  ];
}

function stSqlArgs(
  st: UpsertSubTaskInput,
  epoch: number,
  desiredAction: StoredSubTask["desiredAction"],
  approvedCommitSha: string | null,
): readonly (string | number | null)[] {
  return [
    st.workGroupId, st.issueNumber, st.projectId, st.state, epoch, st.preHaltState,
    st.prNumber, st.headSha, desiredAction, approvedCommitSha, st.haltedReason, st.updatedAt,
  ];
}

function liaisonSqlArgs(liaison: UpsertLiaisonInput, epoch: number): readonly (string | number | null)[] {
  return [liaison.projectId, liaison.state, epoch, liaison.preHaltState, liaison.queueHalted ? 1 : 0, liaison.haltedReason, liaison.updatedAt];
}

export class SqliteHubStateReadCreateRepo {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  createWorkGroup(wg: UpsertWorkGroupInput): StoredWorkGroup {
    const res = this.db.prepare(INSERT_WG_IGNORE_SQL).run(...wgSqlArgs(wg, wg.stateEpoch ?? 1, wg.budgetLimitTokens ?? null));
    if (Number(res.changes) !== 1) throw new HubEntityAlreadyExistsError("work_group", wg.workGroupId);
    return readWorkGroupRequired(this.db, wg.workGroupId);
  }

  getWorkGroup(workGroupId: WorkGroupId): StoredWorkGroup | null {
    const row = this.db.prepare("SELECT * FROM hub_work_groups WHERE work_group_id = ?").get(workGroupId);
    return row === undefined ? null : mapWorkGroupRow(WorkGroupRowSchema.parse(row));
  }

  listWorkGroups(): readonly StoredWorkGroup[] {
    return this.db.prepare("SELECT * FROM hub_work_groups ORDER BY work_group_id ASC").all().map((raw) => mapWorkGroupRow(WorkGroupRowSchema.parse(raw)));
  }

  createSubTask(st: UpsertSubTaskInput): StoredSubTask {
    const res = this.db.prepare(INSERT_ST_IGNORE_SQL).run(...stSqlArgs(st, st.stateEpoch ?? 1, st.desiredAction ?? null, st.approvedCommitSha ?? null));
    if (Number(res.changes) !== 1) throw new HubEntityAlreadyExistsError("sub_task", `${st.workGroupId}#${String(st.issueNumber)}`);
    return readSubTaskRequired(this.db, st.workGroupId, st.issueNumber);
  }

  getSubTask(workGroupId: WorkGroupId, issueNumber: number): StoredSubTask | null {
    const row = this.db.prepare("SELECT * FROM hub_sub_tasks WHERE work_group_id = ? AND issue_number = ?").get(workGroupId, issueNumber);
    return row === undefined ? null : mapSubTaskRow(SubTaskRowSchema.parse(row));
  }

  listSubTasks(workGroupId: WorkGroupId): readonly StoredSubTask[] {
    return this.db.prepare("SELECT * FROM hub_sub_tasks WHERE work_group_id = ? ORDER BY issue_number ASC").all(workGroupId).map((raw) => mapSubTaskRow(SubTaskRowSchema.parse(raw)));
  }

  ensureLiaison(liaison: UpsertLiaisonInput): StoredLiaison {
    this.db.prepare(INSERT_LIAISON_IGNORE_SQL).run(...liaisonSqlArgs(liaison, liaison.stateEpoch ?? 1));
    return readLiaisonRequired(this.db, liaison.projectId);
  }

  getLiaison(projectId: ProjectId): StoredLiaison | null {
    const row = this.db.prepare("SELECT * FROM hub_liaisons WHERE project_id = ?").get(projectId);
    return row === undefined ? null : mapLiaisonRow(LiaisonRowSchema.parse(row));
  }
}

export class SqliteHubStateWriter implements HubStateWritePort {
  private readonly db: DatabaseSync;
  private readonly tx: SqliteHubTxRunner;

  constructor(db: DatabaseSync, tx: SqliteHubTxRunner) {
    this.db = db;
    this.tx = tx;
  }

  runSyncTx<T>(work: () => T): T {
    return this.tx.runSyncTx(work);
  }

  updateWorkGroup(wg: UpsertWorkGroupInput): StoredWorkGroup {
    const existing = this.db.prepare("SELECT * FROM hub_work_groups WHERE work_group_id = ?").get(wg.workGroupId);
    const prev = existing === undefined ? null : mapWorkGroupRow(WorkGroupRowSchema.parse(existing));
    const epoch = wg.stateEpoch ?? (prev === null ? 1 : prev.stateEpoch);
    const budgetLimitTokens = wg.budgetLimitTokens !== undefined ? wg.budgetLimitTokens : (prev === null ? null : prev.budgetLimitTokens);
    this.db.prepare(UPDATE_WG_SQL).run(...wgSqlArgs(wg, epoch, budgetLimitTokens));
    return readWorkGroupRequired(this.db, wg.workGroupId);
  }

  setWorkGroupQueueHalted(workGroupId: WorkGroupId, halted: boolean, reason: string | null, nowIso: string): void {
    this.db.prepare("UPDATE hub_work_groups SET queue_halted = ?, halted_reason = ?, updated_at = ? WHERE work_group_id = ?").run(halted ? 1 : 0, reason, nowIso, workGroupId);
  }

  updateSubTask(st: UpsertSubTaskInput): StoredSubTask {
    const existing = this.db.prepare("SELECT * FROM hub_sub_tasks WHERE work_group_id = ? AND issue_number = ?").get(st.workGroupId, st.issueNumber);
    const prev = existing === undefined ? null : mapSubTaskRow(SubTaskRowSchema.parse(existing));
    const epoch = st.stateEpoch ?? (prev === null ? 1 : prev.stateEpoch);
    const desiredAction = st.desiredAction !== undefined ? st.desiredAction : (prev === null ? null : prev.desiredAction);
    const approvedCommitSha = st.approvedCommitSha !== undefined ? st.approvedCommitSha : (prev === null ? null : prev.approvedCommitSha);
    this.db.prepare(UPDATE_ST_SQL).run(...stSqlArgs(st, epoch, desiredAction, approvedCommitSha));
    return readSubTaskRequired(this.db, st.workGroupId, st.issueNumber);
  }

  saveLiaison(liaison: UpsertLiaisonInput): StoredLiaison {
    const existing = this.db.prepare("SELECT * FROM hub_liaisons WHERE project_id = ?").get(liaison.projectId);
    const epoch = liaison.stateEpoch ?? (existing === undefined ? 1 : mapLiaisonRow(LiaisonRowSchema.parse(existing)).stateEpoch);
    this.db.prepare(SAVE_LIAISON_SQL).run(...liaisonSqlArgs(liaison, epoch));
    return readLiaisonRequired(this.db, liaison.projectId);
  }

  setLiaisonQueueHalted(projectId: ProjectId, halted: boolean, reason: string | null, nowIso: string): void {
    this.db.prepare("UPDATE hub_liaisons SET queue_halted = ?, halted_reason = ?, updated_at = ? WHERE project_id = ?").run(halted ? 1 : 0, reason, nowIso, projectId);
  }
}
