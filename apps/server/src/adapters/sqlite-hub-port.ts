import type { AgentId, HubAlert, HubAlertId, ProjectId, WakeRuleId, WorkGroupId } from "@orca-board/contract";
import type {
  AppendHubEventInput,
  EnqueueHubInboxInput,
  HubEventStatus,
  HubInboxMessage,
  HubInboxStatus,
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
} from "./sqlite-hub-models.ts";

export interface HubStoragePort {
  runSyncTx<T>(work: () => T): T;

  // Events
  appendEvent(input: AppendHubEventInput): { readonly inserted: boolean; readonly event: StoredHubEvent | null };
  listPendingQueueKeys(): readonly string[];
  peekNextPendingEventForQueue(queueKey: string): StoredHubEvent | null;
  peekNextPendingControlEventForQueue(queueKey: string): StoredHubEvent | null;
  listEventsByStatus(status: HubEventStatus): readonly StoredHubEvent[];
  markEventProcessed(eventSeq: number, processedAtIso: string): void;
  markEventHalted(eventSeq: number, errorCode: string, processedAtIso: string): void;
  archiveProcessedEventsForQueue(queueKey: string): number;

  // Terminal watermarks
  upsertTerminalWatermark(input: UpsertTerminalWatermarkInput, forceFromSnapshot?: boolean): StoredTerminalWatermark;
  getTerminalWatermark(agentId: AgentId): StoredTerminalWatermark | null;
  listUnprocessedWatermarks(): readonly StoredTerminalWatermark[];
  markWatermarkProcessed(agentId: AgentId, processedSeq: number, processedTurn: number): void;
  skipWatermarksUpToSeq(snapshotSeq: number): number;
  deleteTerminalWatermarks(agentIds: readonly AgentId[]): number;

  // Known facts
  upsertKnownFact(fact: StoredKnownFact): void;
  listKnownFactsByScope(scopeKey: string): readonly StoredKnownFact[];

  // Two-layer state + liaison (read + insert-only create; mutations live on HubStateWritePort)
  createWorkGroup(wg: UpsertWorkGroupInput): StoredWorkGroup;
  getWorkGroup(workGroupId: WorkGroupId): StoredWorkGroup | null;
  listWorkGroups(): readonly StoredWorkGroup[];
  createSubTask(st: UpsertSubTaskInput): StoredSubTask;
  getSubTask(workGroupId: WorkGroupId, issueNumber: number): StoredSubTask | null;
  listSubTasks(workGroupId: WorkGroupId): readonly StoredSubTask[];
  ensureLiaison(liaison: UpsertLiaisonInput): StoredLiaison;
  getLiaison(projectId: ProjectId): StoredLiaison | null;

  // Rule counters, counter groups & wake locks
  getRuleTriggerCount(scopeKey: string, ruleId: WakeRuleId): number;
  listRuleCounters(): readonly { readonly scopeKey: string; readonly ruleId: WakeRuleId; readonly triggerCount: number }[];
  incrementRuleTriggerCount(scopeKey: string, ruleId: WakeRuleId, nowIso: string): number;
  getCounterGroupTriggerCount(scopeKey: string, groupKey: string): number;
  listCounterGroupCounters(): readonly { readonly scopeKey: string; readonly groupKey: string; readonly triggerCount: number }[];
  incrementCounterGroupTriggerCount(scopeKey: string, groupKey: string, nowIso: string): number;
  resetRuleTriggerCounts(scopeKey: string): void;
  hasWakeLock(lockKey: string): boolean;
  insertWakeLock(params: {
    readonly lockKey: string;
    readonly ruleId: WakeRuleId;
    readonly scopeKey: string;
    readonly subjectKey: string;
    readonly roleSlotKey: string;
    readonly createdAt: string;
  }): boolean;

  // Role-slot inbox
  insertInboxMessage(input: EnqueueHubInboxInput): HubInboxMessage;
  listPendingInboxForSlot(roleSlotKey: string): readonly HubInboxMessage[];
  listInboxByStatus(status: HubInboxStatus): readonly HubInboxMessage[];
  listDispatchingInbox(): readonly HubInboxMessage[];
  listRoleSlotsWithPendingInbox(): readonly string[];
  claimPendingInboxForWake(params: {
    readonly roleSlotKey: string;
    readonly messageIds: readonly string[];
    readonly wakeId: string;
    readonly targetAgentId: AgentId;
    readonly nowIso: string;
  }): number;
  markInboxSentByWakeId(wakeId: string): number;
  markInboxDeliveredByWakeId(wakeId: string, deliveredAtIso: string): number;
  rollbackDispatchingWake(params: {
    readonly roleSlotKey: string;
    readonly wakeId: string;
    readonly nowIso: string;
    readonly nextRetryAt: string | null;
    readonly includeSent?: boolean;
    readonly resetRetries?: boolean;
    readonly targetStatus?: "pending" | "parked";
  }): number;
  parkPendingInboxForSlot(roleSlotKey: string): number;
  parkPendingInboxMessages(messageIds: readonly string[]): number;
  parkPendingInboxForWorkGroup(workGroupId: WorkGroupId): number;
  unparkInboxForSlot(roleSlotKey: string): number;
  unparkInboxForWorkGroup(workGroupId: WorkGroupId): number;
  dropInboxMessages(params: {
    readonly messageIds: readonly string[];
    readonly dropReason: string;
    readonly droppedAtIso: string;
  }): number;
  dropInboxForWorkGroup(params: {
    readonly workGroupId: WorkGroupId;
    readonly dropReason: string;
    readonly droppedAtIso: string;
  }): readonly HubInboxMessage[];
  discardInboxForSlot(params: { readonly roleSlotKey: string; readonly releaseWakeLocks: boolean; readonly droppedAtIso?: string }): number;

  // Roles & circuit breakers
  upsertRole(input: UpsertHubRoleInput): StoredHubRole;
  getRole(roleSlotKey: string): StoredHubRole | null;
  getRoleByAgentId(agentId: AgentId): StoredHubRole | null;
  listRoles(): readonly StoredHubRole[];
  listRolesNeedingStop(): readonly StoredHubRole[];
  listRolesNeedingRespawn(): readonly StoredHubRole[];

  // Retiring role instances (slot generation separation)
  insertRetiringRoleInstance(input: InsertRetiringRoleInstanceInput): StoredRetiringRoleInstance;
  listPendingRetiringRoleInstances(roleSlotKey?: string): readonly StoredRetiringRoleInstance[];
  listRetiringRoleInstancesForSlot(roleSlotKey: string): readonly StoredRetiringRoleInstance[];
  markRetiringStopCompleted(roleInstanceId: string, nowIso: string): boolean;
  recordRetiringStopRetry(roleInstanceId: string, retryCount: number, nextRetryAt: string | null, nowIso: string): boolean;
  setRetiringTranscriptFilePath(roleInstanceId: string, transcriptFilePath: string, nowIso: string): boolean;
  listRetiringNeedingTokenSync(): readonly StoredRetiringRoleInstance[];
  markRetiringTokenSyncDone(roleInstanceId: string, nowIso: string): boolean;
  recordRetiringTokenSyncRetry(roleInstanceId: string, retryCount: number, nextRetryAt: string | null, nowIso: string): boolean;
  findRoleInstanceIdByAgentId(agentId: AgentId): string | null;

  // Alarms
  getAlarm(alarmKey: string): StoredHubAlarm | null;
  listAllAlarms(): readonly StoredHubAlarm[];
  listArmedAlarms(): readonly StoredHubAlarm[];
  listAlarmsForSlot(roleSlotKey: string): readonly StoredHubAlarm[];
  getEarliestWakeupDueIso(): string | null;
  upsertArmedAlarm(input: UpsertHubAlarmInput): StoredHubAlarm;
  updateAlarmStateCas(params: UpdateAlarmStateCasInput): StoredHubAlarm | null;
  recordAlarmProbeRetry(alarmKey: string, expectedGeneration: number, retryCount: number, nextProbeAt: string | null, nowIso: string): boolean;
  resetArmedAlarmProbeRetries(nowIso: string): number;
  cancelAlarm(alarmKey: string, nowIso: string): boolean;
  cancelAlarmsForSlot(roleSlotKey: string, nowIso: string): number;
  pauseArmedAlarmsForSlot(roleSlotKey: string, nowIso: string): number;
  resumePausedAlarmsForWorkGroup(workGroupId: WorkGroupId, issueNumber: number | null, nowIso: string): number;

  // Reconcile gate meta
  getReconcileMeta(): StoredReconcileMeta;
  bumpDesiredReconcileRound(nowIso: string): StoredReconcileMeta;
  completeReconcileRound(round: number, snapshotSeq: number, nowIso: string): StoredReconcileMeta;

  // Alerts
  saveHubAlert(alert: HubAlert): void;
  listHubAlerts(filter?: ListHubAlertsFilter): readonly HubAlert[];
  resolveHubAlert(alertId: HubAlertId, resolvedAtIso: string): boolean;

  // Scope locks
  requestScopeLock(input: RequestScopeLockRecordInput): RequestScopeLockRecordResult;
  releaseAndPromoteScopeLocks(params: {
    readonly projectId: ProjectId;
    readonly workGroupId: WorkGroupId;
    readonly nowIso: string;
  }): readonly StoredHubScopeLock[];
  listScopeLocks(projectId?: ProjectId): readonly StoredHubScopeLock[];

  // Fast lane tasks, sealed acceptance tests & decisions
  upsertFastLaneTask(input: UpsertFastLaneTaskInput): StoredFastLaneTask;
  getFastLaneTask(workGroupId: WorkGroupId, issueNumber: number): StoredFastLaneTask | null;
  listFastLaneTasks(): readonly StoredFastLaneTask[];
  updateFastLaneTaskMeta(input: UpdateFastLaneTaskMetaInput): StoredFastLaneTask | null;
  replaceSealedAcceptanceTests(input: ReplaceSealedTestsInput): readonly StoredSealedAcceptanceTest[];
  listSealedAcceptanceTests(workGroupId: WorkGroupId, issueNumber: number): readonly StoredSealedAcceptanceTest[];
  insertFastLaneDecision(input: InsertFastLaneDecisionInput): StoredFastLaneDecision;
  listFastLaneDecisions(workGroupId: WorkGroupId): readonly StoredFastLaneDecision[];
  getWorkGroupTotalTokens(workGroupId: WorkGroupId): number;
}
