import type { DatabaseSync } from "node:sqlite";
import type { AgentId, ProjectId, WorkGroupId } from "@orca-board/contract";
import {
  HubEventRowSchema,
  KnownFactRowSchema,
  LiaisonRowSchema,
  QueueKeyRowSchema,
  ReconcileMetaRowSchema,
  SubTaskRowSchema,
  TerminalWatermarkRowSchema,
  WorkGroupRowSchema,
  mapHubEventRow,
  mapKnownFactRow,
  mapLiaisonRow,
  mapReconcileMetaRow,
  mapSubTaskRow,
  mapWatermarkRow,
  mapWorkGroupRow,
} from "./sqlite-hub-mappers.ts";
import type {
  AppendHubEventInput,
  HubEventStatus,
  StoredHubEvent,
  StoredKnownFact,
  StoredLiaison,
  StoredReconcileMeta,
  StoredSubTask,
  StoredTerminalWatermark,
  StoredWorkGroup,
  UpsertTerminalWatermarkInput,
} from "./sqlite-hub-types.ts";

const INSERT_EVENT_SQL = `INSERT OR IGNORE INTO hub_events (
  event_id, source_key, queue_key, layer, trigger_event, project_id,
  work_group_id, issue_number, subject_key, payload_json, status, error_code, created_at, processed_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)`;

const UPSERT_WATERMARK_LIVE_SQL = `INSERT INTO hub_terminal_watermarks (
  agent_id, terminal_id, status, busy, alive, last_seq, last_turn,
  status_changed_at_ms, processed_seq, processed_turn, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, -1, 0, ?)
ON CONFLICT(agent_id) DO UPDATE SET
  terminal_id = COALESCE(excluded.terminal_id, hub_terminal_watermarks.terminal_id),
  status = CASE WHEN excluded.last_seq > hub_terminal_watermarks.last_seq THEN excluded.status ELSE hub_terminal_watermarks.status END,
  busy = CASE WHEN excluded.last_seq > hub_terminal_watermarks.last_seq THEN excluded.busy ELSE hub_terminal_watermarks.busy END,
  alive = CASE WHEN excluded.last_seq > hub_terminal_watermarks.last_seq THEN excluded.alive ELSE hub_terminal_watermarks.alive END,
  last_turn = MAX(hub_terminal_watermarks.last_turn, excluded.last_turn),
  status_changed_at_ms = CASE WHEN excluded.last_seq > hub_terminal_watermarks.last_seq THEN COALESCE(excluded.status_changed_at_ms, hub_terminal_watermarks.status_changed_at_ms) ELSE hub_terminal_watermarks.status_changed_at_ms END,
  last_seq = MAX(hub_terminal_watermarks.last_seq, excluded.last_seq),
  updated_at = excluded.updated_at`;

const UPSERT_WATERMARK_SNAP_SQL = `INSERT INTO hub_terminal_watermarks (
  agent_id, terminal_id, status, busy, alive, last_seq, last_turn,
  status_changed_at_ms, processed_seq, processed_turn, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(agent_id) DO UPDATE SET
  terminal_id = COALESCE(excluded.terminal_id, hub_terminal_watermarks.terminal_id),
  status = CASE WHEN hub_terminal_watermarks.last_seq <= excluded.last_seq THEN excluded.status ELSE hub_terminal_watermarks.status END,
  busy = CASE WHEN hub_terminal_watermarks.last_seq <= excluded.last_seq THEN excluded.busy ELSE hub_terminal_watermarks.busy END,
  alive = CASE WHEN hub_terminal_watermarks.last_seq <= excluded.last_seq THEN excluded.alive ELSE hub_terminal_watermarks.alive END,
  last_turn = MAX(hub_terminal_watermarks.last_turn, excluded.last_turn),
  status_changed_at_ms = CASE WHEN hub_terminal_watermarks.last_seq <= excluded.last_seq THEN excluded.status_changed_at_ms ELSE hub_terminal_watermarks.status_changed_at_ms END,
  last_seq = MAX(hub_terminal_watermarks.last_seq, excluded.last_seq),
  processed_seq = MAX(hub_terminal_watermarks.processed_seq, excluded.processed_seq),
  processed_turn = MAX(hub_terminal_watermarks.processed_turn, excluded.processed_turn),
  updated_at = excluded.updated_at`;

const UPSERT_FACT_SQL = `INSERT INTO hub_known_facts (
  scope_key, fact_category, fact_event, subject_key, project_id, work_group_id, issue_number, payload_json, observed_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(scope_key, fact_category) DO UPDATE SET
  fact_event = excluded.fact_event, subject_key = excluded.subject_key,
  payload_json = excluded.payload_json, observed_at = excluded.observed_at`;

const UPSERT_WG_SQL = `INSERT INTO hub_work_groups (
  work_group_id, project_id, issue_number, track, state, pre_halt_state, queue_halted, halted_reason, archived_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(work_group_id) DO UPDATE SET
  track = excluded.track, state = excluded.state, pre_halt_state = excluded.pre_halt_state,
  queue_halted = excluded.queue_halted, halted_reason = excluded.halted_reason,
  archived_at = excluded.archived_at, updated_at = excluded.updated_at`;

const UPSERT_ST_SQL = `INSERT INTO hub_sub_tasks (
  work_group_id, issue_number, project_id, state, pre_halt_state, pr_number, head_sha, halted_reason, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(work_group_id, issue_number) DO UPDATE SET
  state = excluded.state, pre_halt_state = excluded.pre_halt_state, pr_number = excluded.pr_number,
  head_sha = excluded.head_sha, halted_reason = excluded.halted_reason, updated_at = excluded.updated_at`;

const UPSERT_LIAISON_SQL = `INSERT INTO hub_liaisons (
  project_id, state, pre_halt_state, queue_halted, halted_reason, updated_at
) VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT(project_id) DO UPDATE SET
  state = excluded.state, pre_halt_state = excluded.pre_halt_state, queue_halted = excluded.queue_halted,
  halted_reason = excluded.halted_reason, updated_at = excluded.updated_at`;

export class SqliteHubEventsRepo {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  appendEvent(input: AppendHubEventInput): { readonly inserted: boolean; readonly event: StoredHubEvent | null } {
    const res = this.db.prepare(INSERT_EVENT_SQL).run(
      input.eventId, input.sourceKey, input.queueKey, input.layer, input.triggerEvent,
      input.projectId, input.workGroupId, input.issueNumber, input.subjectKey,
      JSON.stringify(input.payload), input.createdAt,
    );
    const inserted = Number(res.changes) === 1;
    const row = this.db.prepare("SELECT * FROM hub_events WHERE event_id = ?").get(input.eventId);
    return { inserted, event: row === undefined ? null : mapHubEventRow(HubEventRowSchema.parse(row)) };
  }

  listPendingQueueKeys(): readonly string[] {
    return this.db
      .prepare("SELECT DISTINCT queue_key FROM hub_events WHERE status = 'pending' ORDER BY queue_key ASC")
      .all()
      .map((raw) => QueueKeyRowSchema.parse(raw).queue_key);
  }

  peekNextPendingEventForQueue(queueKey: string): StoredHubEvent | null {
    const row = this.db
      .prepare("SELECT * FROM hub_events WHERE queue_key = ? AND status = 'pending' ORDER BY event_seq ASC LIMIT 1")
      .get(queueKey);
    return row === undefined ? null : mapHubEventRow(HubEventRowSchema.parse(row));
  }

  peekNextPendingControlEventForQueue(queueKey: string): StoredHubEvent | null {
    const row = this.db
      .prepare("SELECT * FROM hub_events WHERE queue_key = ? AND status = 'pending' AND trigger_event IN ('owner_breaker_reset', 'work_group_disbanded', 'action_failed', 'managed_role_lost') ORDER BY event_seq ASC LIMIT 1")
      .get(queueKey);
    return row === undefined ? null : mapHubEventRow(HubEventRowSchema.parse(row));
  }

  listEventsByStatus(status: HubEventStatus): readonly StoredHubEvent[] {
    return this.db
      .prepare("SELECT * FROM hub_events WHERE status = ? ORDER BY event_seq ASC")
      .all(status)
      .map((raw) => mapHubEventRow(HubEventRowSchema.parse(raw)));
  }

  markEventProcessed(eventSeq: number, processedAtIso: string): void {
    this.db
      .prepare("UPDATE hub_events SET status = 'processed', processed_at = ? WHERE event_seq = ?")
      .run(processedAtIso, eventSeq);
  }

  markEventHalted(eventSeq: number, errorCode: string, processedAtIso: string): void {
    this.db
      .prepare("UPDATE hub_events SET status = 'halted', error_code = ?, processed_at = ? WHERE event_seq = ?")
      .run(errorCode, processedAtIso, eventSeq);
  }

  archiveProcessedEventsForQueue(queueKey: string): number {
    const res = this.db
      .prepare("DELETE FROM hub_events WHERE queue_key = ? AND status IN ('processed', 'archived')")
      .run(queueKey);
    return Number(res.changes);
  }

  upsertTerminalWatermark(input: UpsertTerminalWatermarkInput, forceFromSnapshot = false): StoredTerminalWatermark {
    if (forceFromSnapshot) {
      this.db.prepare(UPSERT_WATERMARK_SNAP_SQL).run(
        input.agentId, input.terminalId, input.status, input.busy ? 1 : 0, input.alive ? 1 : 0,
        input.lastSeq, input.lastTurn, input.statusChangedAtMs, input.lastSeq, input.lastTurn, input.updatedAt,
      );
    } else {
      this.db.prepare(UPSERT_WATERMARK_LIVE_SQL).run(
        input.agentId, input.terminalId, input.status, input.busy ? 1 : 0, input.alive ? 1 : 0,
        input.lastSeq, input.lastTurn, input.statusChangedAtMs, input.updatedAt,
      );
    }
    return mapWatermarkRow(
      TerminalWatermarkRowSchema.parse(this.db.prepare("SELECT * FROM hub_terminal_watermarks WHERE agent_id = ?").get(input.agentId)),
    );
  }

  getTerminalWatermark(agentId: AgentId): StoredTerminalWatermark | null {
    const row = this.db.prepare("SELECT * FROM hub_terminal_watermarks WHERE agent_id = ?").get(agentId);
    return row === undefined ? null : mapWatermarkRow(TerminalWatermarkRowSchema.parse(row));
  }

  listUnprocessedWatermarks(): readonly StoredTerminalWatermark[] {
    return this.db
      .prepare("SELECT * FROM hub_terminal_watermarks WHERE last_seq > processed_seq OR last_turn > processed_turn ORDER BY last_seq ASC, agent_id ASC")
      .all()
      .map((raw) => mapWatermarkRow(TerminalWatermarkRowSchema.parse(raw)));
  }

  markWatermarkProcessed(agentId: AgentId, processedSeq: number, processedTurn: number): void {
    this.db
      .prepare("UPDATE hub_terminal_watermarks SET processed_seq = MAX(processed_seq, ?), processed_turn = MAX(processed_turn, ?) WHERE agent_id = ?")
      .run(processedSeq, processedTurn, agentId);
  }

  skipWatermarksUpToSeq(snapshotSeq: number): number {
    const res = this.db
      .prepare("UPDATE hub_terminal_watermarks SET processed_seq = MAX(processed_seq, ?) WHERE last_seq <= ? AND processed_seq < ?")
      .run(snapshotSeq, snapshotSeq, snapshotSeq);
    return Number(res.changes);
  }

  deleteTerminalWatermarks(agentIds: readonly AgentId[]): number {
    if (agentIds.length === 0) return 0;
    const ph = agentIds.map(() => "?").join(", ");
    const res = this.db.prepare(`DELETE FROM hub_terminal_watermarks WHERE agent_id IN (${ph})`).run(...agentIds);
    return Number(res.changes);
  }

  upsertKnownFact(fact: StoredKnownFact): void {
    this.db.prepare(UPSERT_FACT_SQL).run(
      fact.scopeKey, fact.factCategory, fact.factEvent, fact.subjectKey, fact.projectId,
      fact.workGroupId, fact.issueNumber, JSON.stringify(fact.payload), fact.observedAt,
    );
  }

  listKnownFactsByScope(scopeKey: string): readonly StoredKnownFact[] {
    return this.db
      .prepare("SELECT * FROM hub_known_facts WHERE scope_key = ? ORDER BY observed_at ASC, fact_category ASC")
      .all(scopeKey)
      .map((raw) => mapKnownFactRow(KnownFactRowSchema.parse(raw)));
  }

  upsertWorkGroup(wg: StoredWorkGroup): StoredWorkGroup {
    this.db.prepare(UPSERT_WG_SQL).run(
      wg.workGroupId, wg.projectId, wg.issueNumber, wg.track, wg.state, wg.preHaltState,
      wg.queueHalted ? 1 : 0, wg.haltedReason, wg.archivedAt, wg.updatedAt,
    );
    return mapWorkGroupRow(WorkGroupRowSchema.parse(this.db.prepare("SELECT * FROM hub_work_groups WHERE work_group_id = ?").get(wg.workGroupId)));
  }

  getWorkGroup(workGroupId: WorkGroupId): StoredWorkGroup | null {
    const row = this.db.prepare("SELECT * FROM hub_work_groups WHERE work_group_id = ?").get(workGroupId);
    return row === undefined ? null : mapWorkGroupRow(WorkGroupRowSchema.parse(row));
  }

  listWorkGroups(): readonly StoredWorkGroup[] {
    return this.db
      .prepare("SELECT * FROM hub_work_groups ORDER BY work_group_id ASC")
      .all()
      .map((raw) => mapWorkGroupRow(WorkGroupRowSchema.parse(raw)));
  }

  setWorkGroupQueueHalted(workGroupId: WorkGroupId, halted: boolean, reason: string | null, nowIso: string): void {
    this.db
      .prepare("UPDATE hub_work_groups SET queue_halted = ?, halted_reason = ?, updated_at = ? WHERE work_group_id = ?")
      .run(halted ? 1 : 0, reason, nowIso, workGroupId);
  }

  upsertSubTask(st: StoredSubTask): StoredSubTask {
    this.db.prepare(UPSERT_ST_SQL).run(
      st.workGroupId, st.issueNumber, st.projectId, st.state, st.preHaltState, st.prNumber, st.headSha, st.haltedReason, st.updatedAt,
    );
    return mapSubTaskRow(
      SubTaskRowSchema.parse(this.db.prepare("SELECT * FROM hub_sub_tasks WHERE work_group_id = ? AND issue_number = ?").get(st.workGroupId, st.issueNumber)),
    );
  }

  getSubTask(workGroupId: WorkGroupId, issueNumber: number): StoredSubTask | null {
    const row = this.db.prepare("SELECT * FROM hub_sub_tasks WHERE work_group_id = ? AND issue_number = ?").get(workGroupId, issueNumber);
    return row === undefined ? null : mapSubTaskRow(SubTaskRowSchema.parse(row));
  }

  listSubTasks(workGroupId: WorkGroupId): readonly StoredSubTask[] {
    return this.db
      .prepare("SELECT * FROM hub_sub_tasks WHERE work_group_id = ? ORDER BY issue_number ASC")
      .all(workGroupId)
      .map((raw) => mapSubTaskRow(SubTaskRowSchema.parse(raw)));
  }

  upsertLiaison(liaison: StoredLiaison): StoredLiaison {
    this.db.prepare(UPSERT_LIAISON_SQL).run(
      liaison.projectId, liaison.state, liaison.preHaltState, liaison.queueHalted ? 1 : 0, liaison.haltedReason, liaison.updatedAt,
    );
    return mapLiaisonRow(LiaisonRowSchema.parse(this.db.prepare("SELECT * FROM hub_liaisons WHERE project_id = ?").get(liaison.projectId)));
  }

  getLiaison(projectId: ProjectId): StoredLiaison | null {
    const row = this.db.prepare("SELECT * FROM hub_liaisons WHERE project_id = ?").get(projectId);
    return row === undefined ? null : mapLiaisonRow(LiaisonRowSchema.parse(row));
  }

  setLiaisonQueueHalted(projectId: ProjectId, halted: boolean, reason: string | null, nowIso: string): void {
    this.db
      .prepare("UPDATE hub_liaisons SET queue_halted = ?, halted_reason = ?, updated_at = ? WHERE project_id = ?")
      .run(halted ? 1 : 0, reason, nowIso, projectId);
  }

  getReconcileMeta(): StoredReconcileMeta {
    const row = this.db.prepare("SELECT desired_round, completed_round, last_snapshot_seq, updated_at FROM hub_reconcile_meta WHERE id = 1").get();
    if (row === undefined) {
      return { desiredRound: 0, completedRound: 0, lastSnapshotSeq: -1, updatedAt: "1970-01-01T00:00:00.000Z" };
    }
    return mapReconcileMetaRow(ReconcileMetaRowSchema.parse(row));
  }

  bumpDesiredReconcileRound(nowIso: string): StoredReconcileMeta {
    this.db
      .prepare(`INSERT INTO hub_reconcile_meta (id, desired_round, completed_round, last_snapshot_seq, updated_at)
        VALUES (1, 1, 0, -1, ?)
        ON CONFLICT(id) DO UPDATE SET desired_round = hub_reconcile_meta.desired_round + 1, updated_at = excluded.updated_at`)
      .run(nowIso);
    return this.getReconcileMeta();
  }

  completeReconcileRound(round: number, snapshotSeq: number, nowIso: string): StoredReconcileMeta {
    this.db
      .prepare(`INSERT INTO hub_reconcile_meta (id, desired_round, completed_round, last_snapshot_seq, updated_at)
        VALUES (1, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          completed_round = MAX(hub_reconcile_meta.completed_round, excluded.completed_round),
          last_snapshot_seq = MAX(hub_reconcile_meta.last_snapshot_seq, excluded.last_snapshot_seq),
          updated_at = excluded.updated_at`)
      .run(round, round, snapshotSeq, nowIso);
    return this.getReconcileMeta();
  }
}
