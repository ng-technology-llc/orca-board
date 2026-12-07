import type { HubStateWritePort } from "../../adapters/sqlite-hub-state-writer.ts";
import type { HubStoragePort } from "../../adapters/sqlite-hub-types.ts";

export class SimulatedProcessKillError extends Error {
  readonly commitNumber: number;

  constructor(commitNumber: number, site: string) {
    super(`Simulated SIGKILL after commit #${String(commitNumber)} (${site})`);
    this.name = "SimulatedProcessKillError";
    this.commitNumber = commitNumber;
  }
}

export class CommitCrashController {
  private armedAfterCommits: number | null = null;
  private commitCounter = 0;
  private lastKillError: SimulatedProcessKillError | null = null;
  totalKillsTriggered = 0;

  armAfterCommits(n: number): void {
    this.commitCounter = 0;
    this.lastKillError = null;
    this.armedAfterCommits = Math.max(1, Math.floor(n));
  }

  disarm(): void {
    this.armedAfterCommits = null;
    this.commitCounter = 0;
  }

  consumeKillError(): SimulatedProcessKillError | null {
    const err = this.lastKillError;
    this.lastKillError = null;
    return err;
  }

  onCommit(site: string): void {
    if (this.armedAfterCommits === null) return;
    this.commitCounter += 1;
    if (this.commitCounter >= this.armedAfterCommits) {
      const hit = this.commitCounter;
      this.armedAfterCommits = null;
      this.commitCounter = 0;
      this.totalKillsTriggered += 1;
      const err = new SimulatedProcessKillError(hit, site);
      this.lastKillError = err;
      throw err;
    }
  }
}

function buildEventAndStateDelegates(
  inner: HubStoragePort,
  maybeCommit: (site: string) => void,
) {
  return {
    appendEvent: (input: Parameters<HubStoragePort["appendEvent"]>[0]) => {
      const res = inner.appendEvent(input);
      if (res.inserted) maybeCommit("appendEvent");
      return res;
    },
    listPendingQueueKeys: () => inner.listPendingQueueKeys(),
    peekNextPendingEventForQueue: (q: string) => inner.peekNextPendingEventForQueue(q),
    peekNextPendingControlEventForQueue: (q: string) => inner.peekNextPendingControlEventForQueue(q),
    listEventsByStatus: (s: Parameters<HubStoragePort["listEventsByStatus"]>[0]) => inner.listEventsByStatus(s),
    markEventProcessed: (seq: number, iso: string) => { inner.markEventProcessed(seq, iso); maybeCommit("markEventProcessed"); },
    markEventHalted: (seq: number, code: string, iso: string) => { inner.markEventHalted(seq, code, iso); maybeCommit("markEventHalted"); },
    archiveProcessedEventsForQueue: (q: string) => { const n = inner.archiveProcessedEventsForQueue(q); maybeCommit("archiveProcessedEventsForQueue"); return n; },
    upsertTerminalWatermark: (input: Parameters<HubStoragePort["upsertTerminalWatermark"]>[0], force?: boolean) => {
      const wm = inner.upsertTerminalWatermark(input, force);
      maybeCommit("upsertTerminalWatermark");
      return wm;
    },
    getTerminalWatermark: (a: Parameters<HubStoragePort["getTerminalWatermark"]>[0]) => inner.getTerminalWatermark(a),
    listUnprocessedWatermarks: () => inner.listUnprocessedWatermarks(),
    markWatermarkProcessed: (a: Parameters<HubStoragePort["markWatermarkProcessed"]>[0], seq: number, t: number) => {
      inner.markWatermarkProcessed(a, seq, t);
      maybeCommit("markWatermarkProcessed");
    },
    skipWatermarksUpToSeq: (seq: number) => { const n = inner.skipWatermarksUpToSeq(seq); maybeCommit("skipWatermarksUpToSeq"); return n; },
    deleteTerminalWatermarks: (ids: Parameters<HubStoragePort["deleteTerminalWatermarks"]>[0]) => {
      const n = inner.deleteTerminalWatermarks(ids);
      maybeCommit("deleteTerminalWatermarks");
      return n;
    },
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

function buildInboxDelegates(
  inner: HubStoragePort,
  maybeCommit: (site: string) => void,
) {
  return {
    getRuleTriggerCount: (s: string, r: Parameters<HubStoragePort["getRuleTriggerCount"]>[1]) => inner.getRuleTriggerCount(s, r),
    listRuleCounters: () => inner.listRuleCounters(),
    incrementRuleTriggerCount: (s: string, r: Parameters<HubStoragePort["incrementRuleTriggerCount"]>[1], iso: string) => {
      const n = inner.incrementRuleTriggerCount(s, r, iso);
      maybeCommit("incrementRuleTriggerCount");
      return n;
    },
    resetRuleTriggerCounts: (s: string) => { inner.resetRuleTriggerCounts(s); maybeCommit("resetRuleTriggerCounts"); },
    hasWakeLock: (k: string) => inner.hasWakeLock(k),
    insertWakeLock: (p: Parameters<HubStoragePort["insertWakeLock"]>[0]) => { const ok = inner.insertWakeLock(p); if (ok) maybeCommit("insertWakeLock"); return ok; },
    insertInboxMessage: (i: Parameters<HubStoragePort["insertInboxMessage"]>[0]) => { const m = inner.insertInboxMessage(i); maybeCommit("insertInboxMessage"); return m; },
    listPendingInboxForSlot: (s: string) => inner.listPendingInboxForSlot(s),
    listInboxByStatus: (s: Parameters<HubStoragePort["listInboxByStatus"]>[0]) => inner.listInboxByStatus(s),
    listDispatchingInbox: () => inner.listDispatchingInbox(),
    listRoleSlotsWithPendingInbox: () => inner.listRoleSlotsWithPendingInbox(),
    claimPendingInboxForWake: (p: Parameters<HubStoragePort["claimPendingInboxForWake"]>[0]) => {
      const claimed = inner.claimPendingInboxForWake(p);
      if (claimed > 0) maybeCommit("claimPendingInboxForWake");
      return claimed;
    },
    markInboxSentByWakeId: (w: string) => {
      const updated = inner.markInboxSentByWakeId(w);
      if (updated > 0) maybeCommit("markInboxSentByWakeId");
      return updated;
    },
    markInboxDeliveredByWakeId: (w: string, iso: string) => {
      const updated = inner.markInboxDeliveredByWakeId(w, iso);
      if (updated > 0) maybeCommit("markInboxDeliveredByWakeId");
      return updated;
    },
    rollbackDispatchingWake: (p: Parameters<HubStoragePort["rollbackDispatchingWake"]>[0]) => {
      const rolled = inner.rollbackDispatchingWake(p);
      if (rolled > 0) maybeCommit("rollbackDispatchingWake");
      return rolled;
    },
    parkPendingInboxForSlot: (s: string) => { const n = inner.parkPendingInboxForSlot(s); if (n > 0) maybeCommit("parkPendingInboxForSlot"); return n; },
    unparkInboxForSlot: (s: string) => { const n = inner.unparkInboxForSlot(s); if (n > 0) maybeCommit("unparkInboxForSlot"); return n; },
    discardInboxForSlot: (p: Parameters<HubStoragePort["discardInboxForSlot"]>[0]) => { const n = inner.discardInboxForSlot(p); if (n > 0) maybeCommit("discardInboxForSlot"); return n; },
  };
}

function buildRoleAlarmDelegates(
  inner: HubStoragePort,
  maybeCommit: (site: string) => void,
) {
  return {
    upsertRole: (i: Parameters<HubStoragePort["upsertRole"]>[0]) => { const r = inner.upsertRole(i); maybeCommit("upsertRole"); return r; },
    getRole: (s: string) => inner.getRole(s),
    getRoleByAgentId: (a: Parameters<HubStoragePort["getRoleByAgentId"]>[0]) => inner.getRoleByAgentId(a),
    listRoles: () => inner.listRoles(),
    listRolesNeedingStop: () => inner.listRolesNeedingStop(),
    listRolesNeedingRespawn: () => inner.listRolesNeedingRespawn(),
    getAlarm: (k: string) => inner.getAlarm(k),
    listAllAlarms: () => inner.listAllAlarms(),
    listArmedAlarms: () => inner.listArmedAlarms(),
    listAlarmsForSlot: (s: string) => inner.listAlarmsForSlot(s),
    getEarliestWakeupDueIso: () => inner.getEarliestWakeupDueIso(),
    upsertArmedAlarm: (i: Parameters<HubStoragePort["upsertArmedAlarm"]>[0]) => { const a = inner.upsertArmedAlarm(i); maybeCommit("upsertArmedAlarm"); return a; },
    updateAlarmStateCas: (p: Parameters<HubStoragePort["updateAlarmStateCas"]>[0]) => { const a = inner.updateAlarmStateCas(p); if (a !== null) maybeCommit("updateAlarmStateCas"); return a; },
    recordAlarmProbeRetry: (k: string, g: number, c: number, n: string | null, iso: string) => {
      const ok = inner.recordAlarmProbeRetry(k, g, c, n, iso);
      if (ok) maybeCommit("recordAlarmProbeRetry");
      return ok;
    },
    cancelAlarm: (k: string, iso: string) => { const ok = inner.cancelAlarm(k, iso); if (ok) maybeCommit("cancelAlarm"); return ok; },
    cancelAlarmsForSlot: (s: string, iso: string) => { const n = inner.cancelAlarmsForSlot(s, iso); if (n > 0) maybeCommit("cancelAlarmsForSlot"); return n; },
    pauseArmedAlarmsForSlot: (s: string, iso: string) => { const n = inner.pauseArmedAlarmsForSlot(s, iso); if (n > 0) maybeCommit("pauseArmedAlarmsForSlot"); return n; },
    resumePausedAlarmsForWorkGroup: (wg: Parameters<HubStoragePort["resumePausedAlarmsForWorkGroup"]>[0], issue: number | null, iso: string) => {
      const n = inner.resumePausedAlarmsForWorkGroup(wg, issue, iso);
      if (n > 0) maybeCommit("resumePausedAlarmsForWorkGroup");
      return n;
    },
    getReconcileMeta: () => inner.getReconcileMeta(),
    bumpDesiredReconcileRound: (iso: string) => { const m = inner.bumpDesiredReconcileRound(iso); maybeCommit("bumpDesiredReconcileRound"); return m; },
    completeReconcileRound: (r: number, seq: number, iso: string) => { const m = inner.completeReconcileRound(r, seq, iso); maybeCommit("completeReconcileRound"); return m; },
    saveHubAlert: (a: Parameters<HubStoragePort["saveHubAlert"]>[0]) => { inner.saveHubAlert(a); maybeCommit("saveHubAlert"); },
    listHubAlerts: (f?: Parameters<HubStoragePort["listHubAlerts"]>[0]) => inner.listHubAlerts(f),
    resolveHubAlert: (id: Parameters<HubStoragePort["resolveHubAlert"]>[0], iso: string) => { const ok = inner.resolveHubAlert(id, iso); if (ok) maybeCommit("resolveHubAlert"); return ok; },
  };
}

export interface CrashWrappedHubStorage {
  readonly hubStore: HubStoragePort;
  readonly stateWriter: HubStateWritePort;
}

function buildStateWriterDelegates(
  inner: HubStateWritePort,
  wrapTx: <T>(runner: (work: () => T) => T, work: () => T) => T,
  maybeCommit: (site: string) => void,
): HubStateWritePort {
  return {
    runSyncTx: <T>(work: () => T): T => wrapTx((fn) => inner.runSyncTx(fn), work),
    updateWorkGroup: (wg) => { const r = inner.updateWorkGroup(wg); maybeCommit("updateWorkGroup"); return r; },
    setWorkGroupQueueHalted: (id, halted, reason, iso) => {
      inner.setWorkGroupQueueHalted(id, halted, reason, iso);
      maybeCommit("setWorkGroupQueueHalted");
    },
    updateSubTask: (st) => { const r = inner.updateSubTask(st); maybeCommit("updateSubTask"); return r; },
    saveLiaison: (liaison) => { const r = inner.saveLiaison(liaison); maybeCommit("saveLiaison"); return r; },
    setLiaisonQueueHalted: (projectId, halted, reason, iso) => {
      inner.setLiaisonQueueHalted(projectId, halted, reason, iso);
      maybeCommit("setLiaisonQueueHalted");
    },
  };
}

/**
 * Wraps both HubStoragePort and HubStateWritePort with a single shared txDepth counter
 * so SIGKILL lands between top-level commits across either port without false mid-tx fires.
 */
export function wrapHubStoreWithCrashHook(
  bundle: CrashWrappedHubStorage,
  controller: CommitCrashController,
  options?: { readonly omitStateWriterWrap?: boolean },
): CrashWrappedHubStorage {
  let txDepth = 0;
  const maybeCommit = (site: string): void => {
    if (txDepth === 0) controller.onCommit(site);
  };
  const wrapTx = <T>(runner: (work: () => T) => T, work: () => T): T => {
    txDepth += 1;
    let result: T;
    try {
      result = runner(work);
    } finally {
      txDepth -= 1;
    }
    if (txDepth === 0) controller.onCommit("runSyncTx");
    return result;
  };
  const hubStore: HubStoragePort = {
    runSyncTx: <T>(work: () => T): T => wrapTx((fn) => bundle.hubStore.runSyncTx(fn), work),
    ...buildEventAndStateDelegates(bundle.hubStore, maybeCommit),
    ...buildInboxDelegates(bundle.hubStore, maybeCommit),
    ...buildRoleAlarmDelegates(bundle.hubStore, maybeCommit),
  };
  const stateWriter: HubStateWritePort =
    options?.omitStateWriterWrap === true
      ? bundle.stateWriter
      : buildStateWriterDelegates(bundle.stateWriter, wrapTx, maybeCommit);
  return { hubStore, stateWriter };
}
