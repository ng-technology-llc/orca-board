import type { DatabaseSync } from "node:sqlite";
import type { AgentId, HubAlert, HubAlertId, ProjectId, WakeRuleId, WorkGroupId } from "@orca-board/contract";
import { SqliteHubAlarmsRepo } from "./sqlite-hub-alarms-repo.ts";
import { SqliteHubEventsRepo } from "./sqlite-hub-events-repo.ts";
import {
  SqliteHubStateReadCreateRepo,
  SqliteHubStateWriter,
  type HubStateWritePort,
} from "./sqlite-hub-state-writer.ts";
import { SqliteHubInboxRepo, SqliteHubTxRunner } from "./sqlite-hub-tx.ts";
import { SqliteFastLaneRepo } from "./sqlite/sqlite-fast-lane-repo.ts";
import { SqliteHubCountersRepo } from "./sqlite/sqlite-hub-counters-repo.ts";
import { SqliteHubRolesAlertsRepo } from "./sqlite/sqlite-hub-roles-alerts-repo.ts";
import { SqliteHubScopeLocksRepo } from "./sqlite/sqlite-hub-scope-locks-repo.ts";
import { SqliteHubRetiringRepo } from "./sqlite/sqlite-role-slot-retiring.ts";
import type {
  AppendHubEventInput,
  EnqueueHubInboxInput,
  HubEventStatus,
  HubInboxMessage,
  HubInboxStatus,
  HubStoragePort,
  InsertFastLaneDecisionInput,
  InsertRetiringRoleInstanceInput,
  ListHubAlertsFilter,
  ReplaceSealedTestsInput,
  RequestScopeLockRecordInput,
  RequestScopeLockRecordResult,
  StoredFastLaneDecision,
  StoredFastLaneTask,
  StoredHubAlarm,
  StoredHubEvent,
  StoredHubRole,
  StoredHubScopeLock,
  StoredKnownFact,
  StoredLiaison,
  StoredReconcileMeta,
  StoredRetiringRoleInstance,
  StoredSealedAcceptanceTest,
  StoredSubTask,
  StoredTerminalWatermark,
  StoredWorkGroup,
  UpdateAlarmStateCasInput,
  UpdateFastLaneTaskMetaInput,
  UpsertFastLaneTaskInput,
  UpsertHubAlarmInput,
  UpsertHubRoleInput,
  UpsertLiaisonInput,
  UpsertSubTaskInput,
  UpsertTerminalWatermarkInput,
  UpsertWorkGroupInput,
} from "./sqlite-hub-types.ts";

export class SqliteHubRepo implements HubStoragePort {
  private readonly tx: SqliteHubTxRunner;
  private readonly events: SqliteHubEventsRepo;
  private readonly stateReadCreate: SqliteHubStateReadCreateRepo;
  private readonly counters: SqliteHubCountersRepo;
  private readonly inbox: SqliteHubInboxRepo;
  private readonly alarms: SqliteHubAlarmsRepo;
  private readonly rolesAlerts: SqliteHubRolesAlertsRepo;
  private readonly retiring: SqliteHubRetiringRepo;
  private readonly scopeLocks: SqliteHubScopeLocksRepo;
  private readonly fastLane: SqliteFastLaneRepo;

  constructor(db: DatabaseSync, sharedTx?: SqliteHubTxRunner) {
    this.tx = sharedTx ?? new SqliteHubTxRunner(db);
    this.events = new SqliteHubEventsRepo(db);
    this.stateReadCreate = new SqliteHubStateReadCreateRepo(db);
    this.counters = new SqliteHubCountersRepo(db);
    this.inbox = new SqliteHubInboxRepo(db, this.tx);
    this.alarms = new SqliteHubAlarmsRepo(db);
    this.rolesAlerts = new SqliteHubRolesAlertsRepo(db);
    this.retiring = new SqliteHubRetiringRepo(db);
    this.scopeLocks = new SqliteHubScopeLocksRepo(db);
    this.fastLane = new SqliteFastLaneRepo(db);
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

  hasWakeLock(lockKey: string): boolean { return this.rolesAlerts.hasWakeLock(lockKey); }
  insertWakeLock(params: { readonly lockKey: string; readonly ruleId: WakeRuleId; readonly scopeKey: string; readonly subjectKey: string; readonly roleSlotKey: string; readonly createdAt: string }): boolean { return this.rolesAlerts.insertWakeLock(params); }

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

  upsertRole(input: UpsertHubRoleInput): StoredHubRole { return this.rolesAlerts.upsertRole(input); }
  getRole(roleSlotKey: string): StoredHubRole | null { return this.rolesAlerts.getRole(roleSlotKey); }
  getRoleByAgentId(agentId: AgentId): StoredHubRole | null { return this.rolesAlerts.getRoleByAgentId(agentId); }
  listRoles(): readonly StoredHubRole[] { return this.rolesAlerts.listRoles(); }
  listRolesNeedingStop(): readonly StoredHubRole[] { return this.rolesAlerts.listRolesNeedingStop(); }
  listRolesNeedingRespawn(): readonly StoredHubRole[] { return this.rolesAlerts.listRolesNeedingRespawn(); }

  insertRetiringRoleInstance(input: InsertRetiringRoleInstanceInput): StoredRetiringRoleInstance { return this.retiring.insertRetiringRoleInstance(input); }
  listPendingRetiringRoleInstances(roleSlotKey?: string): readonly StoredRetiringRoleInstance[] { return this.retiring.listPendingRetiringRoleInstances(roleSlotKey); }
  listRetiringRoleInstancesForSlot(roleSlotKey: string): readonly StoredRetiringRoleInstance[] { return this.retiring.listRetiringRoleInstancesForSlot(roleSlotKey); }
  markRetiringStopCompleted(roleInstanceId: string, nowIso: string): boolean { return this.retiring.markRetiringStopCompleted(roleInstanceId, nowIso); }
  recordRetiringStopRetry(roleInstanceId: string, retryCount: number, nextRetryAt: string | null, nowIso: string): boolean { return this.retiring.recordRetiringStopRetry(roleInstanceId, retryCount, nextRetryAt, nowIso); }
  setRetiringTranscriptFilePath(roleInstanceId: string, transcriptFilePath: string, nowIso: string): boolean { return this.retiring.setRetiringTranscriptFilePath(roleInstanceId, transcriptFilePath, nowIso); }
  listRetiringNeedingTokenSync(): readonly StoredRetiringRoleInstance[] { return this.retiring.listRetiringNeedingTokenSync(); }
  markRetiringTokenSyncDone(roleInstanceId: string, nowIso: string): boolean { return this.retiring.markRetiringTokenSyncDone(roleInstanceId, nowIso); }
  recordRetiringTokenSyncRetry(roleInstanceId: string, retryCount: number, nextRetryAt: string | null, nowIso: string): boolean { return this.retiring.recordRetiringTokenSyncRetry(roleInstanceId, retryCount, nextRetryAt, nowIso); }
  findRoleInstanceIdByAgentId(agentId: AgentId): string | null { return this.retiring.findRoleInstanceIdByAgentId(agentId); }

  getAlarm(alarmKey: string): StoredHubAlarm | null { return this.alarms.getAlarm(alarmKey); }
  listAllAlarms(): readonly StoredHubAlarm[] { return this.alarms.listAllAlarms(); }
  listArmedAlarms(): readonly StoredHubAlarm[] { return this.alarms.listArmedAlarms(); }
  listAlarmsForSlot(roleSlotKey: string): readonly StoredHubAlarm[] { return this.alarms.listAlarmsForSlot(roleSlotKey); }
  getEarliestWakeupDueIso(): string | null {
    const candidates = [
      this.alarms.getEarliestWakeupDueIso(),
      this.retiring.getEarliestPendingRetryIso(),
      this.fastLane.getEarliestActionRetryIso(),
    ].filter((iso): iso is string => iso !== null);
    if (candidates.length === 0) return null;
    return candidates.reduce((min, cur) => (Date.parse(cur) < Date.parse(min) ? cur : min));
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

  saveHubAlert(alert: HubAlert): void { this.rolesAlerts.saveHubAlert(alert); }
  listHubAlerts(filter?: ListHubAlertsFilter): readonly HubAlert[] { return this.rolesAlerts.listHubAlerts(filter); }
  resolveHubAlert(alertId: HubAlertId, resolvedAtIso: string): boolean { return this.rolesAlerts.resolveHubAlert(alertId, resolvedAtIso); }

  requestScopeLock(input: RequestScopeLockRecordInput): RequestScopeLockRecordResult { return this.scopeLocks.requestScopeLock(input); }
  releaseAndPromoteScopeLocks(params: { readonly projectId: ProjectId; readonly workGroupId: WorkGroupId; readonly nowIso: string }): readonly StoredHubScopeLock[] { return this.scopeLocks.releaseAndPromoteScopeLocks(params); }
  listScopeLocks(projectId?: ProjectId): readonly StoredHubScopeLock[] { return this.scopeLocks.listScopeLocks(projectId); }

  upsertFastLaneTask(input: UpsertFastLaneTaskInput): StoredFastLaneTask { return this.fastLane.upsertFastLaneTask(input); }
  getFastLaneTask(workGroupId: WorkGroupId, issueNumber: number): StoredFastLaneTask | null { return this.fastLane.getFastLaneTask(workGroupId, issueNumber); }
  listFastLaneTasks(): readonly StoredFastLaneTask[] { return this.fastLane.listFastLaneTasks(); }
  updateFastLaneTaskMeta(input: UpdateFastLaneTaskMetaInput): StoredFastLaneTask | null { return this.fastLane.updateFastLaneTaskMeta(input); }
  replaceSealedAcceptanceTests(input: ReplaceSealedTestsInput): readonly StoredSealedAcceptanceTest[] { return this.fastLane.replaceSealedAcceptanceTests(input); }
  listSealedAcceptanceTests(workGroupId: WorkGroupId, issueNumber: number): readonly StoredSealedAcceptanceTest[] { return this.fastLane.listSealedAcceptanceTests(workGroupId, issueNumber); }
  insertFastLaneDecision(input: InsertFastLaneDecisionInput): StoredFastLaneDecision { return this.fastLane.insertFastLaneDecision(input); }
  listFastLaneDecisions(workGroupId: WorkGroupId): readonly StoredFastLaneDecision[] { return this.fastLane.listFastLaneDecisions(workGroupId); }
  getWorkGroupTotalTokens(workGroupId: WorkGroupId): number { return this.fastLane.getWorkGroupTotalTokens(workGroupId); }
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
