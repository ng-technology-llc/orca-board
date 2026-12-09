import type { AgentId, HubAlert, HubAlertId, ProjectId, WorkGroupId } from "@orca-board/contract";
import type { ServerLogger } from "../../adapters/logger.ts";
import type {
  HubInboxMessage, HubStoragePort, ListHubAlertsFilter, RequestScopeLockRecordResult, StoredHubAlarm,
  StoredHubEvent, StoredHubRole, StoredLiaison, StoredSubTask, StoredWorkGroup,
} from "../../adapters/sqlite-hub-types.ts";
import type { HubExecutorActionProvider } from "./executor/action-providers.ts";
import { withTimeout } from "./hub-executor-actions.ts";
import { HubExecutor } from "./hub-executor.ts";
import { emitDroppedInboxAuditLogs } from "./hub-inbox-validity.ts";
import {
  fetchGitHubSnapshotSafely, fetchHerdrSnapshotWithTimeout, settleDispatchingWakesViaConversation,
} from "./hub-reconciler.ts";
import {
  appendDisbandWorkGroupEvent, appendIncomingHubEvent, appendResetRoleBreakerEvent,
  applyHerdrSignalToWatermark, buildHubEffectHandlers, requestScopeLockAtomicInTx,
  upsertArmedTaskAlarm, upsertRegisteredRole, type HubScopeLockRequestInput,
} from "./hub-service-helpers.ts";
import type { HubLiveUnsubscribe, HubService, HubTestSabotage } from "./hub-service-types.ts";
import {
  createNodeTimerScheduler, type HubArmAlarmInput, type HubBoardPushPort, type HubEventInput,
  type HubExternalSnapshotPort, type HubFactProbePort, type HubHerdrLiveSignal,
  type HubLimitsConfig, type HubReconcileReport, type HubRoleRegistrationInput,
  type HubRoleRuntimePort, type HubRuleAppliedCallback, type HubRuleEffectHandlers,
  type HubSubTaskInitInput, type HubTimerScheduler,
  type HubTransitionRule, type HubWorkGroupInitInput,
} from "./hub-types.ts";
import { DEFAULT_HUB_RULES, assertValidHubRules, type HubRuleSccGraph } from "./hub-wake-rules.ts";
import {
  commitReconcileBaselineInTx, runHubProcessingLoopSync, stopWorkGroupForPermanentRespawnFailureInTx,
  tripRoleSlotInTx, type HubStateWritePort,
} from "./processor/index.ts";

export interface CreateHubServiceOptions {
  readonly hubStore: HubStoragePort;
  readonly stateWriter: HubStateWritePort;
  readonly runtime: HubRoleRuntimePort;
  readonly factProbe: HubFactProbePort;
  readonly externalSnapshot: HubExternalSnapshotPort;
  readonly limits: HubLimitsConfig;
  readonly logger: ServerLogger;
  readonly rules?: readonly HubTransitionRule[];
  readonly now?: () => Date;
  readonly scheduler?: HubTimerScheduler;
  readonly actionProviders?: readonly HubExecutorActionProvider[];
  readonly onRuleAppliedInTx?: HubRuleAppliedCallback;
  readonly effectHandlers?: HubRuleEffectHandlers;
  readonly boardPush?: HubBoardPushPort;
  readonly testSabotage?: HubTestSabotage;
  readonly subscribeLiveSources?: (handlers: {
    readonly onEvent: (event: HubEventInput) => Promise<void>;
    readonly onHerdrSignal: (signal: HubHerdrLiveSignal) => Promise<void>;
  }) => Promise<HubLiveUnsubscribe | undefined> | HubLiveUnsubscribe | undefined;
}

export type { HubLiveUnsubscribe, HubService };

class HubServiceImpl implements HubService {
  readonly ruleGraph: HubRuleSccGraph;
  private readonly options: CreateHubServiceOptions;
  private readonly rules: readonly HubTransitionRule[];
  private readonly effectHandlers: HubRuleEffectHandlers;
  private readonly now: () => Date;
  private readonly executor: HubExecutor;
  private desiredRound: number;
  private completedRound: number;
  private stopped = false;
  private unsubscribeLive: HubLiveUnsubscribe | null = null;
  private reconcileTail: Promise<void> = Promise.resolve();

  constructor(options: CreateHubServiceOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.rules = options.rules ?? DEFAULT_HUB_RULES;
    this.effectHandlers = buildHubEffectHandlers(options.hubStore, options.effectHandlers);
    this.ruleGraph = assertValidHubRules(this.rules, { effectHandlers: this.effectHandlers });

    const meta = options.hubStore.getReconcileMeta();
    this.desiredRound = meta.desiredRound;
    this.completedRound = meta.completedRound;

    this.executor = new HubExecutor({
      hubStore: options.hubStore, runtime: options.runtime, factProbe: options.factProbe,
      limits: options.limits, rules: this.rules, logger: options.logger, now: this.now,
      scheduler: options.scheduler ?? createNodeTimerScheduler(),
      ...(options.actionProviders !== undefined ? { actionProviders: options.actionProviders } : {}),
      ...(options.boardPush !== undefined ? { boardPush: options.boardPush } : {}),
      ...(options.testSabotage !== undefined ? { testSabotage: options.testSabotage } : {}),
      isGateOpen: () => this.isGateOpen(), getDesiredReconcileRound: () => this.desiredRound,
      tripRoleSlotInTx: (p) => { tripRoleSlotInTx({ hubStore: options.hubStore, stateWriter: options.stateWriter, rules: this.rules, limits: options.limits, nowIso: p.nowIso, emittedAlerts: p.emittedAlerts }, p); },
      onPermanentRespawnFailureInTx: (p) => { this.handlePermanentRespawnFailure(p); },
      onEventsAppended: async () => { await this.runProcessingAndPush(); },
    });
  }

  private handlePermanentRespawnFailure(params: { readonly roleSlotKey: string; readonly maxRetries: number; readonly nowIso: string }): void {
    const res = stopWorkGroupForPermanentRespawnFailureInTx({
      hubStore: this.options.hubStore, stateWriter: this.options.stateWriter,
      effectHandlers: this.effectHandlers, ...params,
    });
    if (res.droppedInboxEntries.length > 0) emitDroppedInboxAuditLogs(this.options.logger, res.droppedInboxEntries, params.nowIso);
    if (res.emittedAlerts.length > 0) this.executor.pushBoardUpdates(res.emittedAlerts);
  }

  private isGateOpen(): boolean {
    return !this.stopped && this.desiredRound > 0 && this.completedRound >= this.desiredRound;
  }

  isReconciling(): boolean { return this.desiredRound > this.completedRound; }

  private async detachLiveSubscription(): Promise<void> {
    if (this.unsubscribeLive === null) return;
    const unsub = this.unsubscribeLive;
    this.unsubscribeLive = null;
    await unsub();
  }

  private async subscribeLiveFresh(): Promise<void> {
    const subscribe = this.options.subscribeLiveSources;
    if (subscribe === undefined) return;
    await this.detachLiveSubscription();
    const unsub = await subscribe({
      onEvent: async (ev) => { await this.handleEvent(ev); },
      onHerdrSignal: async (sig) => { await this.handleHerdrSignal(sig); },
    });
    const cleanup = typeof unsub === "function" ? unsub : null;
    if (this.stopped && cleanup !== null) { await cleanup(); return; }
    this.unsubscribeLive = cleanup;
  }

  private runProcessingAndPush(): Promise<number> {
    if (!this.isGateOpen()) return Promise.resolve(0);
    const nowIso = this.now().toISOString();
    const res = runHubProcessingLoopSync({
      hubStore: this.options.hubStore, stateWriter: this.options.stateWriter, rules: this.rules,
      limits: this.options.limits, nowIso, effectHandlers: this.effectHandlers,
      ...(this.options.onRuleAppliedInTx !== undefined ? { onRuleAppliedInTx: this.options.onRuleAppliedInTx } : {}),
      ...(this.options.testSabotage !== undefined ? { testSabotage: this.options.testSabotage } : {}),
    });
    if (res.droppedInboxEntries.length > 0) {
      emitDroppedInboxAuditLogs(this.options.logger, res.droppedInboxEntries, nowIso);
    }
    const workDone = res.processedEvents + res.processedWatermarks;
    if (res.emittedAlerts.length > 0 || workDone > 0) this.executor.pushBoardUpdates(res.emittedAlerts);
    return Promise.resolve(workDone);
  }

  async drain(): Promise<void> {
    if (!this.isGateOpen()) return;
    await this.runProcessingAndPush();
    const pass = await this.executor.runPass();
    if (pass.probedAlarms.length > 0 && (await this.runProcessingAndPush()) > 0) {
      await this.executor.runPass();
    }
  }

  private enqueueReconcile(targetRound: number, detachOnFailure: boolean): Promise<HubReconcileReport> {
    const run = this.reconcileTail.then(() => this.executeReconcileRound(targetRound, detachOnFailure));
    this.reconcileTail = run.then(
      () => undefined,
      (err: unknown) => { this.options.logger.error("hub_reconcile_round_failed", { targetRound, error: err }); },
    );
    return run;
  }

  private async executeReconcileRound(targetRound: number, detachOnFailure: boolean): Promise<HubReconcileReport> {
    const round = this.desiredRound;
    try {
      await this.subscribeLiveFresh();
      await this.executor.waitForIdle();
      const timeoutMs = this.options.limits.reconcileTimeoutMs;
      const slotReconcile = this.options.runtime.reconcileSlotTerminals !== undefined
        ? await withTimeout(
            this.options.runtime.reconcileSlotTerminals({
              roles: this.options.hubStore.listRoles(),
              nowIso: this.now().toISOString(),
            }),
            timeoutMs,
            "role slot terminal reconcile",
          )
        : null;
      const herdr = await fetchHerdrSnapshotWithTimeout(this.options.externalSnapshot, timeoutMs);
      const settledDispatchingWakes = await settleDispatchingWakesViaConversation({
        hubStore: this.options.hubStore, runtime: this.options.runtime,
        logger: this.options.logger, nowDate: this.now(),
        ...(this.options.testSabotage?.skipConfirmWakeRead === true ? { skipConfirmWakeRead: true } : {}),
      });
      const github = await fetchGitHubSnapshotSafely(this.options.externalSnapshot, timeoutMs);
      if (!github.ok) this.options.logger.warn("hub_github_reconcile_degraded", { error: github.error });

      if (this.stopped || this.desiredRound !== round) {
        return {
          round: targetRound, snapshotSeq: herdr.seq, syncedTerminals: herdr.terminals.length,
          syncedGitHubItems: github.items.length, githubReconcileOk: github.ok, githubError: github.error,
          settledDispatchingWakes, skippedStaleWatermarks: 0, stoppedRoles: [], wokenSlots: [],
        };
      }

      const committed = commitReconcileBaselineInTx({
        hubStore: this.options.hubStore, stateWriter: this.options.stateWriter, rules: this.rules, limits: this.options.limits,
        round, snapshotSeq: herdr.seq, terminals: herdr.terminals, githubItems: github.items,
        nowIso: this.now().toISOString(),
        ...(slotReconcile !== null ? { keptRoleSlotKeys: slotReconcile.keptRoleSlotKeys } : {}),
        ...(this.options.testSabotage !== undefined ? { testSabotage: this.options.testSabotage } : {}),
      });
      this.completedRound = round;
      if (committed.emittedAlerts.length > 0) this.executor.pushBoardUpdates(committed.emittedAlerts);

      await this.runProcessingAndPush();
      const pass = await this.executor.runPass();
      if (pass.probedAlarms.length > 0) await this.drain();
      return {
        round, snapshotSeq: herdr.seq, syncedTerminals: herdr.terminals.length,
        syncedGitHubItems: github.items.length, githubReconcileOk: github.ok, githubError: github.error,
        settledDispatchingWakes, skippedStaleWatermarks: committed.skippedStaleWatermarks,
        stoppedRoles: pass.stoppedRoles, wokenSlots: pass.wokenSlots,
      };
    } catch (err: unknown) {
      if (detachOnFailure) await this.detachLiveSubscription();
      throw err;
    }
  }

  private bumpRound(): number {
    this.executor.clearSingleTimer();
    const meta = this.options.hubStore.bumpDesiredReconcileRound(this.now().toISOString());
    this.desiredRound = meta.desiredRound;
    return meta.desiredRound;
  }

  start(): Promise<HubReconcileReport> {
    this.stopped = false;
    this.executor.reopen();
    return this.enqueueReconcile(this.bumpRound(), true);
  }

  reconcileAfterReconnect(): Promise<HubReconcileReport> {
    return this.enqueueReconcile(this.bumpRound(), false);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.executor.close();
    await this.detachLiveSubscription();
    await this.reconcileTail;
    await this.executor.waitForIdle();
  }

  initWorkGroup(input: HubWorkGroupInitInput): StoredWorkGroup {
    return this.options.hubStore.createWorkGroup({ workGroupId: input.workGroupId, projectId: input.projectId, issueNumber: input.issueNumber, track: input.track, state: input.initialState ?? "awaiting_plan", preHaltState: null, queueHalted: false, haltedReason: null, archivedAt: null, updatedAt: this.now().toISOString() });
  }
  getWorkGroup(workGroupId: WorkGroupId): StoredWorkGroup | null { return this.options.hubStore.getWorkGroup(workGroupId); }
  initSubTask(input: HubSubTaskInitInput): StoredSubTask {
    return this.options.hubStore.createSubTask({ workGroupId: input.workGroupId, issueNumber: input.issueNumber, projectId: input.projectId, state: input.initialState ?? "queued", preHaltState: null, prNumber: null, headSha: input.initialHeadSha ?? null, desiredAction: null, haltedReason: null, updatedAt: this.now().toISOString() });
  }
  getSubTask(workGroupId: WorkGroupId, issueNumber: number): StoredSubTask | null { return this.options.hubStore.getSubTask(workGroupId, issueNumber); }
  initLiaison(projectId: ProjectId): StoredLiaison {
    return this.options.hubStore.ensureLiaison({ projectId, state: "active", preHaltState: null, queueHalted: false, haltedReason: null, updatedAt: this.now().toISOString() });
  }
  getLiaison(projectId: ProjectId): StoredLiaison | null { return this.options.hubStore.getLiaison(projectId); }
  async disbandWorkGroup(workGroupId: WorkGroupId): Promise<void> {
    if (appendDisbandWorkGroupEvent(this.options.hubStore, workGroupId, this.now().toISOString()) && this.isGateOpen()) await this.drain();
  }
  registerRole(input: HubRoleRegistrationInput): StoredHubRole { return upsertRegisteredRole({ hubStore: this.options.hubStore, limits: this.options.limits, input, nowDate: this.now() }); }
  getRole(roleSlotKey: string): StoredHubRole | null { return this.options.hubStore.getRole(roleSlotKey); }
  getRoleByAgentId(agentId: AgentId): StoredHubRole | null { return this.options.hubStore.getRoleByAgentId(agentId); }
  async resetRoleBreaker(params: { readonly roleSlotKey: string; readonly extendTimeoutMs?: number; readonly resetRuleScopeKeys?: readonly string[] }): Promise<void> {
    if (appendResetRoleBreakerEvent({ hubStore: this.options.hubStore, nowIso: this.now().toISOString(), ...params }) && this.isGateOpen()) await this.drain();
  }
  resetRuleCounters(scopeKey: string): void { this.options.hubStore.resetRuleTriggerCounts(scopeKey); }
  async handleEvent(event: HubEventInput): Promise<StoredHubEvent | null> {
    const appended = appendIncomingHubEvent(this.options.hubStore, event, this.now().toISOString());
    if (appended === null) { this.options.logger.warn("hub_event_payload_rejected", { eventId: event.eventId, triggerEvent: event.triggerEvent }); return null; }
    if (this.isGateOpen()) await this.drain();
    return appended;
  }
  async handleHerdrSignal(signal: HubHerdrLiveSignal): Promise<void> {
    applyHerdrSignalToWatermark(this.options.hubStore, signal, this.now().toISOString());
    if (this.isGateOpen()) await this.drain();
  }
  listPendingInboxForSlot(roleSlotKey: string): readonly HubInboxMessage[] { return this.options.hubStore.listPendingInboxForSlot(roleSlotKey); }
  discardInboxForSlot(params: { readonly roleSlotKey: string; readonly releaseWakeLocks: boolean }): number { return this.options.hubStore.discardInboxForSlot({ ...params, droppedAtIso: this.now().toISOString() }); }
  armTaskAlarm(input: HubArmAlarmInput): StoredHubAlarm {
    const saved = upsertArmedTaskAlarm({ hubStore: this.options.hubStore, limits: this.options.limits, input, nowDate: this.now() });
    this.executor.syncSingleTimer();
    return saved;
  }
  cancelTaskAlarm(alarmKey: string): boolean { const ok = this.options.hubStore.cancelAlarm(alarmKey, this.now().toISOString()); this.executor.syncSingleTimer(); return ok; }
  listArmedAlarms(): readonly StoredHubAlarm[] { return this.options.hubStore.listArmedAlarms(); }
  listAlerts(filter?: ListHubAlertsFilter): readonly HubAlert[] { return this.options.hubStore.listHubAlerts(filter); }
  resolveAlert(alertId: HubAlertId): boolean { return this.options.hubStore.resolveHubAlert(alertId, this.now().toISOString()); }
  async requestScopeLock(input: HubScopeLockRequestInput): Promise<RequestScopeLockRecordResult> {
    const res = requestScopeLockAtomicInTx(this.options.hubStore, input, this.now().toISOString());
    if (res.newlyAcquired && this.isGateOpen()) await this.drain();
    return res;
  }
}

export function createHubService(options: CreateHubServiceOptions): HubService {
  return new HubServiceImpl(options);
}
