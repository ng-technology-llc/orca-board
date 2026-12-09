import type { AgentId, ProjectId, WorkGroupId } from "@orca-board/contract";
import type { HubStateWritePort } from "../../adapters/sqlite-hub-state-writer.ts";
import type { HubRuleLayer, HubStoragePort, HubStoredTriggerEvent } from "../../adapters/sqlite-hub-types.ts";
import { buildFastLaneCrashDelegates } from "./crash-sim/crash-store-fast-lane-delegates.ts";
import {
  CommitCrashController,
  SharedTxCrashTracker,
  SimulatedProcessKillError,
} from "./crash-sim/shared-tx-crash-tracker.ts";

export { CommitCrashController, SharedTxCrashTracker, SimulatedProcessKillError };

export interface CommittedAppendedEvent {
  readonly eventSeq: number; readonly eventId: string; readonly triggerEvent: HubStoredTriggerEvent;
  readonly projectId: ProjectId; readonly workGroupId: WorkGroupId | null; readonly issueNumber: number | null;
  readonly layer: HubRuleLayer; readonly subjectKey: string | null; readonly payload: Readonly<Record<string, unknown>>;
}

export interface CommittedBreakerAlert {
  readonly projectId: ProjectId; readonly workGroupId: WorkGroupId | null; readonly agentId: AgentId | null; readonly reason: string;
}

interface CommittedArmedAlarm {
  readonly alarmKey: string;
  readonly layer: HubRuleLayer;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly roleSlotKey: string;
}

export interface TxCommitRecord {
  readonly site: string; readonly appendedEvents: readonly CommittedAppendedEvent[];
  readonly processedEventSeqs: readonly number[]; readonly haltedEventSeqs: readonly number[];
  readonly processedWatermarks: readonly { readonly agentId: AgentId; readonly turn: number }[];
  readonly completedReconcile: boolean;
  readonly claimedWakes: readonly { readonly roleSlotKey: string; readonly wakeId: string }[];
  readonly rolledBackWakes: readonly { readonly roleSlotKey: string; readonly wakeId: string }[];
  readonly droppedLockKeys: readonly string[]; readonly trippedAlerts: readonly CommittedBreakerAlert[];
  readonly armedAlarms: readonly CommittedArmedAlarm[];
  readonly firedAlarms: readonly { readonly alarmKey: string; readonly dueAt: string }[];
  readonly resetRuleScopes: readonly string[];
}

export interface StoreCommitHooks {
  readonly allocateCommitSeq: () => number;
  readonly onCommitBatch: (batch: TxCommitRecord, commitSeq: number) => void;
  readonly onCommitKilled: (commitSeq: number) => void;
}

export interface HubStoreCrashBundle {
  readonly hubStore: HubStoragePort;
  readonly stateWriter: HubStateWritePort;
}

export interface CrashWrappedHubStorage extends HubStoreCrashBundle {
  readonly tracker: SharedTxCrashTracker;
}

interface MutableTxBatch {
  appendedEvents: CommittedAppendedEvent[];
  processedEventSeqs: number[];
  haltedEventSeqs: number[];
  processedWatermarks: { readonly agentId: AgentId; readonly turn: number }[];
  completedReconcile: boolean;
  claimedWakes: { readonly roleSlotKey: string; readonly wakeId: string }[];
  rolledBackWakes: { readonly roleSlotKey: string; readonly wakeId: string }[];
  droppedLockKeys: string[];
  trippedAlerts: CommittedBreakerAlert[];
  armedAlarms: CommittedArmedAlarm[];
  firedAlarms: { readonly alarmKey: string; readonly dueAt: string }[];
  resetRuleScopes: string[];
}

function createEmptyBatch(): MutableTxBatch {
  return {
    appendedEvents: [], processedEventSeqs: [], haltedEventSeqs: [], processedWatermarks: [],
    completedReconcile: false, claimedWakes: [], rolledBackWakes: [], droppedLockKeys: [],
    trippedAlerts: [], armedAlarms: [], firedAlarms: [], resetRuleScopes: [],
  };
}

function buildEventAndStateDelegates(inner: HubStoragePort, batch: () => MutableTxBatch, maybeCommit: (site: string) => void) {
  return {
    appendEvent: (input: Parameters<HubStoragePort["appendEvent"]>[0]) => {
      const res = inner.appendEvent(input);
      if (res.inserted && res.event !== null) {
        batch().appendedEvents.push({
          eventSeq: res.event.eventSeq, eventId: input.eventId, triggerEvent: input.triggerEvent,
          projectId: input.projectId, workGroupId: input.workGroupId, issueNumber: input.issueNumber,
          layer: input.layer, subjectKey: input.subjectKey, payload: input.payload,
        });
        maybeCommit("appendEvent");
      }
      return res;
    },
    listPendingQueueKeys: () => inner.listPendingQueueKeys(),
    peekNextPendingEventForQueue: (q: string) => inner.peekNextPendingEventForQueue(q),
    peekNextPendingControlEventForQueue: (q: string) => inner.peekNextPendingControlEventForQueue(q),
    listEventsByStatus: (s: Parameters<HubStoragePort["listEventsByStatus"]>[0]) => inner.listEventsByStatus(s),
    markEventProcessed: (seq: number, iso: string) => { inner.markEventProcessed(seq, iso); batch().processedEventSeqs.push(seq); maybeCommit("markEventProcessed"); },
    markEventHalted: (seq: number, code: string, iso: string) => { inner.markEventHalted(seq, code, iso); batch().haltedEventSeqs.push(seq); maybeCommit("markEventHalted"); },
    archiveProcessedEventsForQueue: (q: string) => { const n = inner.archiveProcessedEventsForQueue(q); maybeCommit("archiveProcessedEventsForQueue"); return n; },
    upsertTerminalWatermark: (input: Parameters<HubStoragePort["upsertTerminalWatermark"]>[0], force?: boolean) => { const wm = inner.upsertTerminalWatermark(input, force); maybeCommit("upsertTerminalWatermark"); return wm; },
    getTerminalWatermark: (a: Parameters<HubStoragePort["getTerminalWatermark"]>[0]) => inner.getTerminalWatermark(a),
    listUnprocessedWatermarks: () => inner.listUnprocessedWatermarks(),
    markWatermarkProcessed: (a: Parameters<HubStoragePort["markWatermarkProcessed"]>[0], seq: number, t: number) => { inner.markWatermarkProcessed(a, seq, t); batch().processedWatermarks.push({ agentId: a, turn: t }); maybeCommit("markWatermarkProcessed"); },
    skipWatermarksUpToSeq: (seq: number) => { const n = inner.skipWatermarksUpToSeq(seq); maybeCommit("skipWatermarksUpToSeq"); return n; },
    deleteTerminalWatermarks: (ids: Parameters<HubStoragePort["deleteTerminalWatermarks"]>[0]) => { const n = inner.deleteTerminalWatermarks(ids); maybeCommit("deleteTerminalWatermarks"); return n; },
    upsertKnownFact: (f: Parameters<HubStoragePort["upsertKnownFact"]>[0]) => { inner.upsertKnownFact(f); maybeCommit("upsertKnownFact"); },
    listKnownFactsByScope: (s: string) => inner.listKnownFactsByScope(s),
    createWorkGroup: (wg: Parameters<HubStoragePort["createWorkGroup"]>[0]) => { const r = inner.createWorkGroup(wg); maybeCommit("createWorkGroup"); return r; },
    getWorkGroup: (id: Parameters<HubStoragePort["getWorkGroup"]>[0]) => inner.getWorkGroup(id),
    listWorkGroups: () => inner.listWorkGroups(),
    createSubTask: (st: Parameters<HubStoragePort["createSubTask"]>[0]) => { const r = inner.createSubTask(st); maybeCommit("createSubTask"); return r; },
    getSubTask: (wg: Parameters<HubStoragePort["getSubTask"]>[0], issue: number) => inner.getSubTask(wg, issue),
    listSubTasks: (wg: Parameters<HubStoragePort["listSubTasks"]>[0]) => inner.listSubTasks(wg),
    ensureLiaison: (l: Parameters<HubStoragePort["ensureLiaison"]>[0]) => { const r = inner.ensureLiaison(l); maybeCommit("ensureLiaison"); return r; },
    getLiaison: (p: Parameters<HubStoragePort["getLiaison"]>[0]) => inner.getLiaison(p),
  };
}

function buildInboxDropDelegates(inner: HubStoragePort, batch: () => MutableTxBatch, maybeCommit: (site: string) => void) {
  return {
    parkPendingInboxForSlot: (s: string) => { const n = inner.parkPendingInboxForSlot(s); if (n > 0) maybeCommit("parkPendingInboxForSlot"); return n; },
    parkPendingInboxMessages: (ids: readonly string[]) => { const n = inner.parkPendingInboxMessages(ids); if (n > 0) maybeCommit("parkPendingInboxMessages"); return n; },
    parkPendingInboxForWorkGroup: (wg: Parameters<HubStoragePort["parkPendingInboxForWorkGroup"]>[0]) => { const n = inner.parkPendingInboxForWorkGroup(wg); if (n > 0) maybeCommit("parkPendingInboxForWorkGroup"); return n; },
    unparkInboxForSlot: (s: string) => { const n = inner.unparkInboxForSlot(s); if (n > 0) maybeCommit("unparkInboxForSlot"); return n; },
    unparkInboxForWorkGroup: (wg: Parameters<HubStoragePort["unparkInboxForWorkGroup"]>[0]) => { const n = inner.unparkInboxForWorkGroup(wg); if (n > 0) maybeCommit("unparkInboxForWorkGroup"); return n; },
    dropInboxMessages: (p: Parameters<HubStoragePort["dropInboxMessages"]>[0]) => {
      const n = inner.dropInboxMessages(p);
      if (n > 0) { batch().droppedLockKeys.push(...inner.listInboxByStatus("dropped").map((m) => m.lockKey)); maybeCommit("dropInboxMessages"); }
      return n;
    },
    dropInboxForWorkGroup: (p: Parameters<HubStoragePort["dropInboxForWorkGroup"]>[0]) => {
      const dropped = inner.dropInboxForWorkGroup(p);
      if (dropped.length > 0) { batch().droppedLockKeys.push(...dropped.map((m) => m.lockKey)); maybeCommit("dropInboxForWorkGroup"); }
      return dropped;
    },
    discardInboxForSlot: (p: Parameters<HubStoragePort["discardInboxForSlot"]>[0]) => {
      const n = inner.discardInboxForSlot(p);
      if (n > 0) {
        if (!p.releaseWakeLocks) batch().droppedLockKeys.push(...inner.listInboxByStatus("dropped").map((m) => m.lockKey));
        maybeCommit("discardInboxForSlot");
      }
      return n;
    },
  };
}

function buildInboxDelegates(inner: HubStoragePort, batch: () => MutableTxBatch, maybeCommit: (site: string) => void) {
  return {
    getRuleTriggerCount: (s: string, r: Parameters<HubStoragePort["getRuleTriggerCount"]>[1]) => inner.getRuleTriggerCount(s, r),
    listRuleCounters: () => inner.listRuleCounters(),
    incrementRuleTriggerCount: (s: string, r: Parameters<HubStoragePort["incrementRuleTriggerCount"]>[1], iso: string) => { const n = inner.incrementRuleTriggerCount(s, r, iso); maybeCommit("incrementRuleTriggerCount"); return n; },
    getCounterGroupTriggerCount: (s: string, g: string) => inner.getCounterGroupTriggerCount(s, g),
    listCounterGroupCounters: () => inner.listCounterGroupCounters(),
    incrementCounterGroupTriggerCount: (s: string, g: string, iso: string) => { const n = inner.incrementCounterGroupTriggerCount(s, g, iso); maybeCommit("incrementCounterGroupTriggerCount"); return n; },
    resetRuleTriggerCounts: (s: string) => { inner.resetRuleTriggerCounts(s); batch().resetRuleScopes.push(s); maybeCommit("resetRuleTriggerCounts"); },
    hasWakeLock: (k: string) => inner.hasWakeLock(k),
    insertWakeLock: (p: Parameters<HubStoragePort["insertWakeLock"]>[0]) => { const ok = inner.insertWakeLock(p); if (ok) maybeCommit("insertWakeLock"); return ok; },
    insertInboxMessage: (i: Parameters<HubStoragePort["insertInboxMessage"]>[0]) => { const m = inner.insertInboxMessage(i); maybeCommit("insertInboxMessage"); return m; },
    listPendingInboxForSlot: (s: string) => inner.listPendingInboxForSlot(s),
    listInboxByStatus: (s: Parameters<HubStoragePort["listInboxByStatus"]>[0]) => inner.listInboxByStatus(s),
    listDispatchingInbox: () => inner.listDispatchingInbox(),
    listRoleSlotsWithPendingInbox: () => inner.listRoleSlotsWithPendingInbox(),
    claimPendingInboxForWake: (p: Parameters<HubStoragePort["claimPendingInboxForWake"]>[0]) => {
      const claimed = inner.claimPendingInboxForWake(p);
      if (claimed > 0) { batch().claimedWakes.push({ roleSlotKey: p.roleSlotKey, wakeId: p.wakeId }); maybeCommit("claimPendingInboxForWake"); }
      return claimed;
    },
    markInboxSentByWakeId: (w: string) => { const updated = inner.markInboxSentByWakeId(w); if (updated > 0) maybeCommit("markInboxSentByWakeId"); return updated; },
    markInboxDeliveredByWakeId: (w: string, iso: string) => { const updated = inner.markInboxDeliveredByWakeId(w, iso); if (updated > 0) maybeCommit("markInboxDeliveredByWakeId"); return updated; },
    rollbackDispatchingWake: (p: Parameters<HubStoragePort["rollbackDispatchingWake"]>[0]) => {
      const rolled = inner.rollbackDispatchingWake(p);
      if (rolled > 0) { batch().rolledBackWakes.push({ roleSlotKey: p.roleSlotKey, wakeId: p.wakeId }); maybeCommit("rollbackDispatchingWake"); }
      return rolled;
    },
    ...buildInboxDropDelegates(inner, batch, maybeCommit),
  };
}

function buildRoleAlarmDelegates(inner: HubStoragePort, batch: () => MutableTxBatch, maybeCommit: (site: string) => void) {
  return {
    upsertRole: (i: Parameters<HubStoragePort["upsertRole"]>[0]) => { const r = inner.upsertRole(i); maybeCommit("upsertRole"); return r; },
    getRole: (s: string) => inner.getRole(s),
    getRoleByAgentId: (a: Parameters<HubStoragePort["getRoleByAgentId"]>[0]) => inner.getRoleByAgentId(a),
    listRoles: () => inner.listRoles(),
    listRolesNeedingStop: () => inner.listRolesNeedingStop(),
    listRolesNeedingRespawn: () => inner.listRolesNeedingRespawn(),
    insertRetiringRoleInstance: (i: Parameters<HubStoragePort["insertRetiringRoleInstance"]>[0]) => { const r = inner.insertRetiringRoleInstance(i); maybeCommit("insertRetiringRoleInstance"); return r; },
    listPendingRetiringRoleInstances: (s?: string) => inner.listPendingRetiringRoleInstances(s),
    listRetiringRoleInstancesForSlot: (s: string) => inner.listRetiringRoleInstancesForSlot(s),
    markRetiringStopCompleted: (id: string, iso: string) => { const ok = inner.markRetiringStopCompleted(id, iso); if (ok) maybeCommit("markRetiringStopCompleted"); return ok; },
    recordRetiringStopRetry: (id: string, c: number, n: string | null, iso: string) => { const ok = inner.recordRetiringStopRetry(id, c, n, iso); if (ok) maybeCommit("recordRetiringStopRetry"); return ok; },
    findRoleInstanceIdByAgentId: (a: Parameters<HubStoragePort["findRoleInstanceIdByAgentId"]>[0]) => inner.findRoleInstanceIdByAgentId(a),
    getAlarm: (k: string) => inner.getAlarm(k),
    listAllAlarms: () => inner.listAllAlarms(),
    listArmedAlarms: () => inner.listArmedAlarms(),
    listAlarmsForSlot: (s: string) => inner.listAlarmsForSlot(s),
    getEarliestWakeupDueIso: () => inner.getEarliestWakeupDueIso(),
    upsertArmedAlarm: (i: Parameters<HubStoragePort["upsertArmedAlarm"]>[0]) => {
      const a = inner.upsertArmedAlarm(i);
      batch().armedAlarms.push({ alarmKey: a.alarmKey, layer: a.layer, projectId: a.projectId, workGroupId: a.workGroupId, issueNumber: a.issueNumber, roleSlotKey: a.roleSlotKey });
      maybeCommit("upsertArmedAlarm");
      return a;
    },
    updateAlarmStateCas: (p: Parameters<HubStoragePort["updateAlarmStateCas"]>[0]) => {
      const a = inner.updateAlarmStateCas(p);
      if (a !== null) {
        if (p.nextState === "fired") batch().firedAlarms.push({ alarmKey: a.alarmKey, dueAt: a.dueAt });
        maybeCommit("updateAlarmStateCas");
      }
      return a;
    },
    recordAlarmProbeRetry: (k: string, g: number, c: number, n: string | null, iso: string) => { const ok = inner.recordAlarmProbeRetry(k, g, c, n, iso); if (ok) maybeCommit("recordAlarmProbeRetry"); return ok; },
    resetArmedAlarmProbeRetries: (iso: string) => { const n = inner.resetArmedAlarmProbeRetries(iso); if (n > 0) maybeCommit("resetArmedAlarmProbeRetries"); return n; },
    cancelAlarm: (k: string, iso: string) => { const ok = inner.cancelAlarm(k, iso); if (ok) maybeCommit("cancelAlarm"); return ok; },
    cancelAlarmsForSlot: (s: string, iso: string) => { const n = inner.cancelAlarmsForSlot(s, iso); if (n > 0) maybeCommit("cancelAlarmsForSlot"); return n; },
    pauseArmedAlarmsForSlot: (s: string, iso: string) => { const n = inner.pauseArmedAlarmsForSlot(s, iso); if (n > 0) maybeCommit("pauseArmedAlarmsForSlot"); return n; },
    resumePausedAlarmsForWorkGroup: (wg: Parameters<HubStoragePort["resumePausedAlarmsForWorkGroup"]>[0], issue: number | null, iso: string) => { const n = inner.resumePausedAlarmsForWorkGroup(wg, issue, iso); if (n > 0) maybeCommit("resumePausedAlarmsForWorkGroup"); return n; },
    getReconcileMeta: () => inner.getReconcileMeta(),
    bumpDesiredReconcileRound: (iso: string) => { const m = inner.bumpDesiredReconcileRound(iso); maybeCommit("bumpDesiredReconcileRound"); return m; },
    completeReconcileRound: (r: number, seq: number, iso: string) => { const m = inner.completeReconcileRound(r, seq, iso); batch().completedReconcile = true; maybeCommit("completeReconcileRound"); return m; },
    saveHubAlert: (a: Parameters<HubStoragePort["saveHubAlert"]>[0]) => {
      inner.saveHubAlert(a);
      if (a.kind === "circuit_breaker_tripped") {
        batch().trippedAlerts.push({ projectId: a.projectId, workGroupId: a.workGroupId, agentId: a.agentId, reason: a.params.reason });
      }
      maybeCommit("saveHubAlert");
    },
    listHubAlerts: (f?: Parameters<HubStoragePort["listHubAlerts"]>[0]) => inner.listHubAlerts(f),
    resolveHubAlert: (id: Parameters<HubStoragePort["resolveHubAlert"]>[0], iso: string) => { const ok = inner.resolveHubAlert(id, iso); if (ok) maybeCommit("resolveHubAlert"); return ok; },
    requestScopeLock: (i: Parameters<HubStoragePort["requestScopeLock"]>[0]) => { const r = inner.requestScopeLock(i); maybeCommit("requestScopeLock"); return r; },
    releaseAndPromoteScopeLocks: (p: Parameters<HubStoragePort["releaseAndPromoteScopeLocks"]>[0]) => { const r = inner.releaseAndPromoteScopeLocks(p); maybeCommit("releaseAndPromoteScopeLocks"); return r; },
    listScopeLocks: (p?: Parameters<HubStoragePort["listScopeLocks"]>[0]) => inner.listScopeLocks(p),
  };
}

function buildStateWriterDelegates(
  inner: HubStateWritePort,
  wrapTx: <T>(runner: (work: () => T) => T, work: () => T) => T,
  maybeCommit: (site: string) => void,
): HubStateWritePort {
  return {
    runSyncTx: <T>(work: () => T): T => wrapTx((fn) => inner.runSyncTx(fn), work),
    updateWorkGroup: (wg) => { const r = inner.updateWorkGroup(wg); maybeCommit("updateWorkGroup"); return r; },
    setWorkGroupQueueHalted: (id, halted, reason, iso) => { inner.setWorkGroupQueueHalted(id, halted, reason, iso); maybeCommit("setWorkGroupQueueHalted"); },
    updateSubTask: (st) => { const r = inner.updateSubTask(st); maybeCommit("updateSubTask"); return r; },
    saveLiaison: (liaison) => { const r = inner.saveLiaison(liaison); maybeCommit("saveLiaison"); return r; },
    setLiaisonQueueHalted: (projectId, halted, reason, iso) => { inner.setLiaisonQueueHalted(projectId, halted, reason, iso); maybeCommit("setLiaisonQueueHalted"); },
  };
}

/**
 * Wraps both HubStoragePort and HubStateWritePort with a single SharedTxCrashTracker
 * so SIGKILL lands between top-level commits across any attached port and notifies shadow hooks.
 */
export function wrapHubStoreWithCrashHook(
  bundle: HubStoreCrashBundle,
  controller: CommitCrashController,
  options?: { readonly omitStateWriterWrap?: boolean; readonly hooks?: StoreCommitHooks },
): CrashWrappedHubStorage {
  let activeBatch = createEmptyBatch();
  const getBatch = (): MutableTxBatch => activeBatch;
  const hooks = options?.hooks;
  const tracker = new SharedTxCrashTracker(controller, {
    onBeforeCommit: (site) => {
      const committed: TxCommitRecord = { site, ...activeBatch };
      activeBatch = createEmptyBatch();
      const commitSeq = hooks?.allocateCommitSeq() ?? 0;
      hooks?.onCommitBatch(committed, commitSeq);
      return commitSeq;
    },
    onCommitKilled: (commitSeq) => {
      hooks?.onCommitKilled(commitSeq);
    },
    onTopLevelRollback: () => {
      activeBatch = createEmptyBatch();
    },
  });
  const maybeCommit = (site: string): void => {
    tracker.recordWrite(site);
  };
  const wrapTx = <T>(runner: (work: () => T) => T, work: () => T): T => tracker.runSyncTx(runner, work);
  const hubStore: HubStoragePort = {
    runSyncTx: <T>(work: () => T): T => wrapTx((fn) => bundle.hubStore.runSyncTx(fn), work),
    ...buildEventAndStateDelegates(bundle.hubStore, getBatch, maybeCommit),
    ...buildInboxDelegates(bundle.hubStore, getBatch, maybeCommit),
    ...buildRoleAlarmDelegates(bundle.hubStore, getBatch, maybeCommit),
    ...buildFastLaneCrashDelegates(bundle.hubStore, maybeCommit),
  };
  const stateWriter: HubStateWritePort =
    options?.omitStateWriterWrap === true
      ? bundle.stateWriter
      : buildStateWriterDelegates(bundle.stateWriter, wrapTx, maybeCommit);
  return { hubStore, stateWriter, tracker };
}
