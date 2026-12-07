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
} from "./sqlite-hub-models.ts";
import type { SqliteHubTxRunner } from "./sqlite-hub-tx.ts";

const INSERT_WG_IGNORE_SQL = `INSERT OR IGNORE INTO hub_work_groups (
  work_group_id, project_id, issue_number, track, state, pre_halt_state, queue_halted, halted_reason, archived_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const UPDATE_WG_SQL = `INSERT INTO hub_work_groups (
  work_group_id, project_id, issue_number, track, state, pre_halt_state, queue_halted, halted_reason, archived_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(work_group_id) DO UPDATE SET
  track = excluded.track, state = excluded.state, pre_halt_state = excluded.pre_halt_state,
  queue_halted = excluded.queue_halted, halted_reason = excluded.halted_reason,
  archived_at = excluded.archived_at, updated_at = excluded.updated_at`;

const INSERT_ST_IGNORE_SQL = `INSERT OR IGNORE INTO hub_sub_tasks (
  work_group_id, issue_number, project_id, state, pre_halt_state, pr_number, head_sha, halted_reason, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const UPDATE_ST_SQL = `INSERT INTO hub_sub_tasks (
  work_group_id, issue_number, project_id, state, pre_halt_state, pr_number, head_sha, halted_reason, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(work_group_id, issue_number) DO UPDATE SET
  state = excluded.state, pre_halt_state = excluded.pre_halt_state, pr_number = excluded.pr_number,
  head_sha = excluded.head_sha, halted_reason = excluded.halted_reason, updated_at = excluded.updated_at`;

const INSERT_LIAISON_IGNORE_SQL = `INSERT OR IGNORE INTO hub_liaisons (
  project_id, state, pre_halt_state, queue_halted, halted_reason, updated_at
) VALUES (?, ?, ?, ?, ?, ?)`;

const SAVE_LIAISON_SQL = `INSERT INTO hub_liaisons (
  project_id, state, pre_halt_state, queue_halted, halted_reason, updated_at
) VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT(project_id) DO UPDATE SET
  state = excluded.state, pre_halt_state = excluded.pre_halt_state, queue_halted = excluded.queue_halted,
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
  updateWorkGroup(wg: StoredWorkGroup): StoredWorkGroup;
  setWorkGroupQueueHalted(
    workGroupId: WorkGroupId,
    halted: boolean,
    reason: string | null,
    nowIso: string,
  ): void;
  updateSubTask(st: StoredSubTask): StoredSubTask;
  saveLiaison(liaison: StoredLiaison): StoredLiaison;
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

function wgSqlArgs(wg: StoredWorkGroup): readonly (string | number | null)[] {
  return [wg.workGroupId, wg.projectId, wg.issueNumber, wg.track, wg.state, wg.preHaltState, wg.queueHalted ? 1 : 0, wg.haltedReason, wg.archivedAt, wg.updatedAt];
}

function stSqlArgs(st: StoredSubTask): readonly (string | number | null)[] {
  return [st.workGroupId, st.issueNumber, st.projectId, st.state, st.preHaltState, st.prNumber, st.headSha, st.haltedReason, st.updatedAt];
}

function liaisonSqlArgs(liaison: StoredLiaison): readonly (string | number | null)[] {
  return [liaison.projectId, liaison.state, liaison.preHaltState, liaison.queueHalted ? 1 : 0, liaison.haltedReason, liaison.updatedAt];
}

export class SqliteHubStateReadCreateRepo {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  createWorkGroup(wg: StoredWorkGroup): StoredWorkGroup {
    const res = this.db.prepare(INSERT_WG_IGNORE_SQL).run(...wgSqlArgs(wg));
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

  createSubTask(st: StoredSubTask): StoredSubTask {
    const res = this.db.prepare(INSERT_ST_IGNORE_SQL).run(...stSqlArgs(st));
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

  ensureLiaison(liaison: StoredLiaison): StoredLiaison {
    this.db.prepare(INSERT_LIAISON_IGNORE_SQL).run(...liaisonSqlArgs(liaison));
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

  updateWorkGroup(wg: StoredWorkGroup): StoredWorkGroup {
    this.db.prepare(UPDATE_WG_SQL).run(...wgSqlArgs(wg));
    return readWorkGroupRequired(this.db, wg.workGroupId);
  }

  setWorkGroupQueueHalted(workGroupId: WorkGroupId, halted: boolean, reason: string | null, nowIso: string): void {
    this.db.prepare("UPDATE hub_work_groups SET queue_halted = ?, halted_reason = ?, updated_at = ? WHERE work_group_id = ?").run(halted ? 1 : 0, reason, nowIso, workGroupId);
  }

  updateSubTask(st: StoredSubTask): StoredSubTask {
    this.db.prepare(UPDATE_ST_SQL).run(...stSqlArgs(st));
    return readSubTaskRequired(this.db, st.workGroupId, st.issueNumber);
  }

  saveLiaison(liaison: StoredLiaison): StoredLiaison {
    this.db.prepare(SAVE_LIAISON_SQL).run(...liaisonSqlArgs(liaison));
    return readLiaisonRequired(this.db, liaison.projectId);
  }

  setLiaisonQueueHalted(projectId: ProjectId, halted: boolean, reason: string | null, nowIso: string): void {
    this.db.prepare("UPDATE hub_liaisons SET queue_halted = ?, halted_reason = ?, updated_at = ? WHERE project_id = ?").run(halted ? 1 : 0, reason, nowIso, projectId);
  }
}
