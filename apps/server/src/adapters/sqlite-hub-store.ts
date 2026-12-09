import type { DatabaseSync } from "node:sqlite";
import type { AgentId, HubAlert, HubAlertId, ProjectId, WakeRuleId, WorkGroupId } from "@orca-board/contract";
import { SqliteHubAlarmsRepo } from "./sqlite-hub-alarms-repo.ts";
import { SqliteHubEventsRepo } from "./sqlite-hub-events-repo.ts";
import {
  HubAlertRowSchema,
  HubRoleRowSchema,
  mapHubAlertRow,
  mapHubRoleRow,
} from "./sqlite-hub-mappers.ts";
import { SqliteHubCountersRepo } from "./sqlite/sqlite-hub-counters-repo.ts";
import { SqliteHubScopeLocksRepo } from "./sqlite/sqlite-hub-scope-locks-repo.ts";
import {
  SqliteHubStateReadCreateRepo,
  SqliteHubStateWriter,
  type HubStateWritePort,
} from "./sqlite-hub-state-writer.ts";
import { SqliteHubInboxRepo, SqliteHubTxRunner } from "./sqlite-hub-tx.ts";
import { SqliteHubRetiringRepo } from "./sqlite/sqlite-role-slot-retiring.ts";
import type {
  AppendHubEventInput,
  EnqueueHubInboxInput,
  HubEventStatus,
  HubInboxMessage,
  HubInboxStatus,
  HubStoragePort,
  InsertRetiringRoleInstanceInput,
  ListHubAlertsFilter,
  RequestScopeLockRecordInput,
  RequestScopeLockRecordResult,
  StoredHubAlarm,
  StoredHubEvent,
  StoredHubRole,
  StoredHubScopeLock,
  StoredKnownFact,
  StoredLiaison,
  StoredReconcileMeta,
  StoredRetiringRoleInstance,
  StoredSubTask,
  StoredTerminalWatermark,
  StoredWorkGroup,
  UpdateAlarmStateCasInput,
  UpsertHubAlarmInput,
  UpsertHubRoleInput,
  UpsertLiaisonInput,
  UpsertSubTaskInput,
  UpsertTerminalWatermarkInput,
  UpsertWorkGroupInput,
} from "./sqlite-hub-types.ts";

const UPSERT_ROLE_SQL = `INSERT INTO hub_roles (
  role_slot_key, project_id, work_group_id, issue_number, role, agent_id, terminal_id,
  desired_state, confirmed_state, started_at, timeout_at,
  wake_count, max_wake_count, bypass_turn_count, max_bypass_turn_count,
  last_observed_turn, expected_hub_turns, active_hub_turn, tripped_reason, tripped_at,
  action_retry_count, next_action_retry_at, instance_generation, spawn_reason,
  allow_unisolated_fallback, waiting_since, wait_warned_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(role_slot_key) DO UPDATE SET
  project_id = excluded.project_id, work_group_id = excluded.work_group_id, issue_number = excluded.issue_number,
  role = excluded.role, agent_id = excluded.agent_id, terminal_id = excluded.terminal_id,
  desired_state = excluded.desired_state, confirmed_state = excluded.confirmed_state,
  started_at = excluded.started_at, timeout_at = excluded.timeout_at,
  wake_count = excluded.wake_count, max_wake_count = excluded.max_wake_count,
  bypass_turn_count = excluded.bypass_turn_count, max_bypass_turn_count = excluded.max_bypass_turn_count,
  last_observed_turn = excluded.last_observed_turn, expected_hub_turns = excluded.expected_hub_turns,
  active_hub_turn = excluded.active_hub_turn, tripped_reason = excluded.tripped_reason, tripped_at = excluded.tripped_at,
  action_retry_count = excluded.action_retry_count, next_action_retry_at = excluded.next_action_retry_at,
  instance_generation = excluded.instance_generation, spawn_reason = excluded.spawn_reason,
  allow_unisolated_fallback = excluded.allow_unisolated_fallback, waiting_since = excluded.waiting_since,
  wait_warned_at = excluded.wait_warned_at, updated_at = excluded.updated_at`;

export class SqliteHubRepo implements HubStoragePort {
  private readonly db: DatabaseSync;
  private readonly tx: SqliteHubTxRunner;
  private readonly events: SqliteHubEventsRepo;
  private readonly stateReadCreate: SqliteHubStateReadCreateRepo;
  private readonly counters: SqliteHubCountersRepo;
  private readonly inbox: SqliteHubInboxRepo;
  private readonly alarms: SqliteHubAlarmsRepo;
  private readonly retiring: SqliteHubRetiringRepo;
  private readonly scopeLocks: SqliteHubScopeLocksRepo;

  constructor(db: DatabaseSync, sharedTx?: SqliteHubTxRunner) {
    this.db = db;
    this.tx = sharedTx ?? new SqliteHubTxRunner(db);
    this.events = new SqliteHubEventsRepo(db);
    this.stateReadCreate = new SqliteHubStateReadCreateRepo(db);
    this.counters = new SqliteHubCountersRepo(db);
    this.inbox = new SqliteHubInboxRepo(db, this.tx);
    this.alarms = new SqliteHubAlarmsRepo(db);
    this.retiring = new SqliteHubRetiringRepo(db);
    this.scopeLocks = new SqliteHubScopeLocksRepo(db);
  }

  runSyncTx<T>(work: () => T): T { return this.tx.runSyncTx(work); }

  appendEvent(input: AppendHubEventInput): { readonly inserted: boolean; readonly event: StoredHubEvent | null } { return this.events.appendEvent(input); }
  listPendingQueueKeys(): readonly string[] { return this.events.listPendingQueueKeys(); }
  peekNextPendingEventForQueue(queueKey: string): StoredHubEvent | null { return this.events.peekNextPendingEventForQueue(queueKey); }
  peekNextPendingControlEventForQueue(queueKey: string): StoredHubEvent | null { return this.events.peekNextPendingControlEventForQueue(queueKey); }
  listEventsByStatus(status: HubEventStatus): readonly StoredHubEvent[] { return this.events.listEventsByStatus(status); }
  markEventProcessed(eventSeq: number, processedAtIso: string): void { this.events.markEventProcessed(eventSeq, processedAtIso); }
  markEventHalted(eventSeq: number, errorCode: string, processedAtIso: string): void { this.events.markEventHalted(eventSeq, errorCode, processedAtIso); }
  archiveProcessedEventsForQueue(queueKey: string): number { return this.events.archiveProcessedEventsForQueue(queueKey); }

  upsertTerminalWatermark(input: UpsertTerminalWatermarkInput, forceFromSnapshot?: boolean): StoredTerminalWatermark { return this.events.upsertTerminalWatermark(input, forceFromSnapshot); }
  getTerminalWatermark(agentId: AgentId): StoredTerminalWatermark | null { return this.events.getTerminalWatermark(agentId); }
  listUnprocessedWatermarks(): readonly StoredTerminalWatermark[] { return this.events.listUnprocessedWatermarks(); }
  markWatermarkProcessed(agentId: AgentId, processedSeq: number, processedTurn: number): void { this.events.markWatermarkProcessed(agentId, processedSeq, processedTurn); }
  skipWatermarksUpToSeq(snapshotSeq: number): number { return this.events.skipWatermarksUpToSeq(snapshotSeq); }
  deleteTerminalWatermarks(agentIds: readonly AgentId[]): number { return this.events.deleteTerminalWatermarks(agentIds); }

  upsertKnownFact(fact: StoredKnownFact): void { this.events.upsertKnownFact(fact); }
  listKnownFactsByScope(scopeKey: string): readonly StoredKnownFact[] { return this.events.listKnownFactsByScope(scopeKey); }

  createWorkGroup(wg: UpsertWorkGroupInput): StoredWorkGroup { return this.stateReadCreate.createWorkGroup(wg); }
  getWorkGroup(workGroupId: WorkGroupId): StoredWorkGroup | null { return this.stateReadCreate.getWorkGroup(workGroupId); }
  listWorkGroups(): readonly StoredWorkGroup[] { return this.stateReadCreate.listWorkGroups(); }
  createSubTask(st: UpsertSubTaskInput): StoredSubTask { return this.stateReadCreate.createSubTask(st); }
  getSubTask(workGroupId: WorkGroupId, issueNumber: number): StoredSubTask | null { return this.stateReadCreate.getSubTask(workGroupId, issueNumber); }
  listSubTasks(workGroupId: WorkGroupId): readonly StoredSubTask[] { return this.stateReadCreate.listSubTasks(workGroupId); }
  ensureLiaison(liaison: UpsertLiaisonInput): StoredLiaison { return this.stateReadCreate.ensureLiaison(liaison); }
  getLiaison(projectId: ProjectId): StoredLiaison | null { return this.stateReadCreate.getLiaison(projectId); }

  getRuleTriggerCount(scopeKey: string, ruleId: WakeRuleId): number { return this.counters.getRuleTriggerCount(scopeKey, ruleId); }
  listRuleCounters(): readonly { readonly scopeKey: string; readonly ruleId: WakeRuleId; readonly triggerCount: number }[] { return this.counters.listRuleCounters(); }
  incrementRuleTriggerCount(scopeKey: string, ruleId: WakeRuleId, nowIso: string): number { return this.counters.incrementRuleTriggerCount(scopeKey, ruleId, nowIso); }
  getCounterGroupTriggerCount(scopeKey: string, groupKey: string): number { return this.counters.getCounterGroupTriggerCount(scopeKey, groupKey); }
  listCounterGroupCounters(): readonly { readonly scopeKey: string; readonly groupKey: string; readonly triggerCount: number }[] { return this.counters.listCounterGroupCounters(); }
  incrementCounterGroupTriggerCount(scopeKey: string, groupKey: string, nowIso: string): number { return this.counters.incrementCounterGroupTriggerCount(scopeKey, groupKey, nowIso); }
  resetRuleTriggerCounts(scopeKey: string): void { this.counters.resetRuleTriggerCounts(scopeKey); }

  hasWakeLock(lockKey: string): boolean {
    return this.db.prepare("SELECT 1 AS hit FROM hub_wake_locks WHERE lock_key = ?").get(lockKey) !== undefined;
  }

  insertWakeLock(params: {
    readonly lockKey: string;
    readonly ruleId: WakeRuleId;
    readonly scopeKey: string;
    readonly subjectKey: string;
    readonly roleSlotKey: string;
    readonly createdAt: string;
  }): boolean {
    const res = this.db
      .prepare("INSERT OR IGNORE INTO hub_wake_locks (lock_key, rule_id, scope_key, subject_key, role_slot_key, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(params.lockKey, params.ruleId, params.scopeKey, params.subjectKey, params.roleSlotKey, params.createdAt);
    return Number(res.changes) === 1;
  }

  insertInboxMessage(input: EnqueueHubInboxInput): HubInboxMessage { return this.inbox.insertInboxMessage(input); }
  listPendingInboxForSlot(roleSlotKey: string): readonly HubInboxMessage[] { return this.inbox.listPendingInboxForSlot(roleSlotKey); }
  listInboxByStatus(status: HubInboxStatus): readonly HubInboxMessage[] { return this.inbox.listInboxByStatus(status); }
  listDispatchingInbox(): readonly HubInboxMessage[] { return this.inbox.listDispatchingInbox(); }
  listRoleSlotsWithPendingInbox(): readonly string[] { return this.inbox.listRoleSlotsWithPendingInbox(); }
  claimPendingInboxForWake(params: { readonly roleSlotKey: string; readonly messageIds: readonly string[]; readonly wakeId: string; readonly targetAgentId: AgentId; readonly nowIso: string }): number { return this.inbox.claimPendingInboxForWake(params); }
  markInboxSentByWakeId(wakeId: string): number { return this.inbox.markInboxSentByWakeId(wakeId); }
  markInboxDeliveredByWakeId(wakeId: string, deliveredAtIso: string): number { return this.inbox.markInboxDeliveredByWakeId(wakeId, deliveredAtIso); }
  rollbackDispatchingWake(params: { readonly roleSlotKey: string; readonly wakeId: string; readonly nowIso: string; readonly nextRetryAt: string | null; readonly includeSent?: boolean; readonly resetRetries?: boolean; readonly targetStatus?: "pending" | "parked" }): number { return this.inbox.rollbackDispatchingWake(params); }
  parkPendingInboxForSlot(roleSlotKey: string): number { return this.inbox.parkPendingInboxForSlot(roleSlotKey); }
  parkPendingInboxMessages(messageIds: readonly string[]): number { return this.inbox.parkPendingInboxMessages(messageIds); }
  parkPendingInboxForWorkGroup(workGroupId: WorkGroupId): number { return this.inbox.parkPendingInboxForWorkGroup(workGroupId); }
  unparkInboxForSlot(roleSlotKey: string): number { return this.inbox.unparkInboxForSlot(roleSlotKey); }
  unparkInboxForWorkGroup(workGroupId: WorkGroupId): number { return this.inbox.unparkInboxForWorkGroup(workGroupId); }
  dropInboxMessages(params: { readonly messageIds: readonly string[]; readonly dropReason: string; readonly droppedAtIso: string }): number { return this.inbox.dropInboxMessages(params); }
  dropInboxForWorkGroup(params: { readonly workGroupId: WorkGroupId; readonly dropReason: string; readonly droppedAtIso: string }): readonly HubInboxMessage[] { return this.inbox.dropInboxForWorkGroup(params); }
  discardInboxForSlot(params: { readonly roleSlotKey: string; readonly releaseWakeLocks: boolean; readonly droppedAtIso?: string }): number { return this.inbox.discardInboxForSlot(params); }

  upsertRole(input: UpsertHubRoleInput): StoredHubRole {
    this.db.prepare(UPSERT_ROLE_SQL).run(
      input.roleSlotKey, input.projectId, input.workGroupId, input.issueNumber, input.role,
      input.agentId, input.terminalId, input.desiredState, input.confirmedState,
      input.startedAt, input.timeoutAt, input.wakeCount, input.maxWakeCount,
      input.bypassTurnCount, input.maxBypassTurnCount, input.lastObservedTurn,
      input.expectedHubTurns, input.activeHubTurn ? 1 : 0, input.trippedReason, input.trippedAt,
      input.actionRetryCount, input.nextActionRetryAt, input.instanceGeneration ?? 0,
      input.spawnReason ?? "initial", input.allowUnisolatedFallback === true ? 1 : 0,
      input.waitingSince ?? null, input.waitWarnedAt ?? null, input.updatedAt,
    );
    return mapHubRoleRow(HubRoleRowSchema.parse(this.db.prepare("SELECT * FROM hub_roles WHERE role_slot_key = ?").get(input.roleSlotKey)));
  }

  getRole(roleSlotKey: string): StoredHubRole | null {
    const row = this.db.prepare("SELECT * FROM hub_roles WHERE role_slot_key = ?").get(roleSlotKey);
    return row === undefined ? null : mapHubRoleRow(HubRoleRowSchema.parse(row));
  }

  getRoleByAgentId(agentId: AgentId): StoredHubRole | null {
    const row = this.db.prepare("SELECT * FROM hub_roles WHERE agent_id = ?").get(agentId);
    return row === undefined ? null : mapHubRoleRow(HubRoleRowSchema.parse(row));
  }

  listRoles(): readonly StoredHubRole[] {
    return this.db
      .prepare("SELECT * FROM hub_roles ORDER BY role_slot_key ASC")
      .all()
      .map((raw) => mapHubRoleRow(HubRoleRowSchema.parse(raw)));
  }

  listRolesNeedingStop(): readonly StoredHubRole[] {
    return this.db
      .prepare("SELECT * FROM hub_roles WHERE desired_state = 'stopped' AND confirmed_state = 'running' AND agent_id IS NOT NULL ORDER BY role_slot_key ASC")
      .all()
      .map((raw) => mapHubRoleRow(HubRoleRowSchema.parse(raw)));
  }

  listRolesNeedingRespawn(): readonly StoredHubRole[] {
    return this.db
      .prepare("SELECT * FROM hub_roles WHERE desired_state = 'running' AND confirmed_state IN ('stopped', 'lost') AND tripped_reason IS NULL ORDER BY role_slot_key ASC")
      .all()
      .map((raw) => mapHubRoleRow(HubRoleRowSchema.parse(raw)));
  }

  insertRetiringRoleInstance(input: InsertRetiringRoleInstanceInput): StoredRetiringRoleInstance { return this.retiring.insertRetiringRoleInstance(input); }
  listPendingRetiringRoleInstances(roleSlotKey?: string): readonly StoredRetiringRoleInstance[] { return this.retiring.listPendingRetiringRoleInstances(roleSlotKey); }
  listRetiringRoleInstancesForSlot(roleSlotKey: string): readonly StoredRetiringRoleInstance[] { return this.retiring.listRetiringRoleInstancesForSlot(roleSlotKey); }
  markRetiringStopCompleted(roleInstanceId: string, nowIso: string): boolean { return this.retiring.markRetiringStopCompleted(roleInstanceId, nowIso); }
  recordRetiringStopRetry(roleInstanceId: string, retryCount: number, nextRetryAt: string | null, nowIso: string): boolean { return this.retiring.recordRetiringStopRetry(roleInstanceId, retryCount, nextRetryAt, nowIso); }
  findRoleInstanceIdByAgentId(agentId: AgentId): string | null { return this.retiring.findRoleInstanceIdByAgentId(agentId); }

  getAlarm(alarmKey: string): StoredHubAlarm | null { return this.alarms.getAlarm(alarmKey); }
  listAllAlarms(): readonly StoredHubAlarm[] { return this.alarms.listAllAlarms(); }
  listArmedAlarms(): readonly StoredHubAlarm[] { return this.alarms.listArmedAlarms(); }
  listAlarmsForSlot(roleSlotKey: string): readonly StoredHubAlarm[] { return this.alarms.listAlarmsForSlot(roleSlotKey); }
  getEarliestWakeupDueIso(): string | null {
    const a = this.alarms.getEarliestWakeupDueIso();
    const r = this.retiring.getEarliestPendingRetryIso();
    if (a === null) return r;
    if (r === null) return a;
    return Date.parse(r) < Date.parse(a) ? r : a;
  }
  upsertArmedAlarm(input: UpsertHubAlarmInput): StoredHubAlarm { return this.alarms.upsertArmedAlarm(input); }
  updateAlarmStateCas(params: UpdateAlarmStateCasInput): StoredHubAlarm | null { return this.alarms.updateAlarmStateCas(params); }
  recordAlarmProbeRetry(alarmKey: string, expectedGeneration: number, retryCount: number, nextProbeAt: string | null, nowIso: string): boolean { return this.alarms.recordAlarmProbeRetry(alarmKey, expectedGeneration, retryCount, nextProbeAt, nowIso); }
  resetArmedAlarmProbeRetries(nowIso: string): number { return this.alarms.resetArmedAlarmProbeRetries(nowIso); }
  cancelAlarm(alarmKey: string, nowIso: string): boolean { return this.alarms.cancelAlarm(alarmKey, nowIso); }
  cancelAlarmsForSlot(roleSlotKey: string, nowIso: string): number { return this.alarms.cancelAlarmsForSlot(roleSlotKey, nowIso); }
  pauseArmedAlarmsForSlot(roleSlotKey: string, nowIso: string): number { return this.alarms.pauseArmedAlarmsForSlot(roleSlotKey, nowIso); }
  resumePausedAlarmsForWorkGroup(workGroupId: WorkGroupId, issueNumber: number | null, nowIso: string): number { return this.alarms.resumePausedAlarmsForWorkGroup(workGroupId, issueNumber, nowIso); }

  getReconcileMeta(): StoredReconcileMeta { return this.events.getReconcileMeta(); }
  bumpDesiredReconcileRound(nowIso: string): StoredReconcileMeta { return this.events.bumpDesiredReconcileRound(nowIso); }
  completeReconcileRound(round: number, snapshotSeq: number, nowIso: string): StoredReconcileMeta { return this.events.completeReconcileRound(round, snapshotSeq, nowIso); }

  saveHubAlert(alert: HubAlert): void {
    this.db
      .prepare(`INSERT INTO hub_alerts (alert_id, kind, severity, project_id, work_group_id, issue_number, agent_id, payload_json, created_at, resolved_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(alert_id) DO UPDATE SET severity = excluded.severity, payload_json = excluded.payload_json, resolved_at = excluded.resolved_at`)
      .run(alert.alertId, alert.kind, alert.severity, alert.projectId, alert.workGroupId, alert.issueNumber, alert.agentId, JSON.stringify(alert), alert.createdAt, alert.resolvedAt);
  }

  listHubAlerts(filter?: ListHubAlertsFilter): readonly HubAlert[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter?.projectId !== undefined) { clauses.push("project_id = ?"); params.push(filter.projectId); }
    if (filter?.workGroupId !== undefined) { clauses.push("work_group_id = ?"); params.push(filter.workGroupId); }
    if (filter?.unresolvedOnly === true) clauses.push("resolved_at IS NULL");
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db
      .prepare(`SELECT payload_json, resolved_at FROM hub_alerts ${where} ORDER BY created_at ASC, alert_id ASC`)
      .all(...params)
      .map((raw) => mapHubAlertRow(HubAlertRowSchema.parse(raw)));
  }

  resolveHubAlert(alertId: HubAlertId, resolvedAtIso: string): boolean {
    const res = this.db
      .prepare("UPDATE hub_alerts SET resolved_at = ? WHERE alert_id = ? AND resolved_at IS NULL")
      .run(resolvedAtIso, alertId);
    return Number(res.changes) === 1;
  }

  requestScopeLock(input: RequestScopeLockRecordInput): RequestScopeLockRecordResult { return this.scopeLocks.requestScopeLock(input); }
  releaseAndPromoteScopeLocks(params: { readonly projectId: ProjectId; readonly workGroupId: WorkGroupId; readonly nowIso: string }): readonly StoredHubScopeLock[] { return this.scopeLocks.releaseAndPromoteScopeLocks(params); }
  listScopeLocks(projectId?: ProjectId): readonly StoredHubScopeLock[] { return this.scopeLocks.listScopeLocks(projectId); }
}

export function createSqliteHubBundle(db: DatabaseSync): {
  readonly hubStore: HubStoragePort;
  readonly stateWriter: HubStateWritePort;
} {
  const sharedTx = new SqliteHubTxRunner(db);
  return {
    hubStore: new SqliteHubRepo(db, sharedTx),
    stateWriter: new SqliteHubStateWriter(db, sharedTx),
  };
}
