import { randomBytes } from "node:crypto";
import type { AgentId, HubAlert, HubAlertId, ProjectId, WorkGroupId } from "@orca-board/contract";
import type {
  HubInboxMessage,
  ListHubAlertsFilter,
  StoredHubAlarm,
  StoredHubEvent,
  StoredHubRole,
  StoredLiaison,
  StoredSubTask,
  StoredWorkGroup,
} from "../../adapters/sqlite-hub-types.ts";
import { HubExecutor } from "./hub-executor.ts";
import { runHubProcessingLoopSync } from "./hub-processor.ts";
import {
  commitReconcileBaselineInTx,
  fetchGitHubSnapshotSafely,
  fetchHerdrSnapshotWithTimeout,
  settleDispatchingWakesViaConversation,
} from "./hub-reconciler.ts";
import { applyHerdrSignalToWatermark, upsertRegisteredRole } from "./hub-service-helpers.ts";
import type { CreateHubServiceOptions, HubLiveUnsubscribe, HubService } from "./hub-service-types.ts";
import {
  createNodeTimerScheduler,
  type HubArmAlarmInput,
  type HubEventInput,
  type HubHerdrLiveSignal,
  type HubReconcileReport,
  type HubRoleRegistrationInput,
  type HubSubTaskInitInput,
  type HubTransitionRule,
  type HubWorkGroupInitInput,
} from "./hub-types.ts";
import {
  DEFAULT_HUB_RULES,
  assertValidHubRules,
  isRegisteredHubTriggerEvent,
  type HubRuleSccGraph,
} from "./hub-wake-rules.ts";

export type { CreateHubServiceOptions, HubLiveUnsubscribe, HubService };

class HubServiceImpl implements HubService {
  readonly ruleGraph: HubRuleSccGraph;
  private readonly options: CreateHubServiceOptions;
  private readonly rules: readonly HubTransitionRule[];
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
    this.ruleGraph = assertValidHubRules(this.rules);

    const meta = options.hubStore.getReconcileMeta();
    this.desiredRound = meta.desiredRound;
    this.completedRound = meta.completedRound;

    this.executor = new HubExecutor({
      hubStore: options.hubStore, stateWriter: options.stateWriter, runtime: options.runtime, factProbe: options.factProbe,
      limits: options.limits, rules: this.rules, logger: options.logger, now: this.now,
      scheduler: options.scheduler ?? createNodeTimerScheduler(),
      ...(options.boardPush !== undefined ? { boardPush: options.boardPush } : {}),
      ...(options.testSabotage !== undefined ? { testSabotage: options.testSabotage } : {}),
      isGateOpen: () => this.isGateOpen(),
      getDesiredReconcileRound: () => this.desiredRound,
      onEventsAppended: async () => { await this.runProcessingAndPush(); },
    });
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
    const res = runHubProcessingLoopSync({
      hubStore: this.options.hubStore, stateWriter: this.options.stateWriter, rules: this.rules,
      limits: this.options.limits, nowIso: this.now().toISOString(),
      ...(this.options.testSabotage !== undefined ? { testSabotage: this.options.testSabotage } : {}),
    });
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
    return this.options.hubStore.createWorkGroup({
      workGroupId: input.workGroupId, projectId: input.projectId, issueNumber: input.issueNumber,
      track: input.track, state: input.initialState ?? "awaiting_plan", preHaltState: null,
      queueHalted: false, haltedReason: null, archivedAt: null, updatedAt: this.now().toISOString(),
    });
  }

  getWorkGroup(workGroupId: WorkGroupId): StoredWorkGroup | null { return this.options.hubStore.getWorkGroup(workGroupId); }

  initSubTask(input: HubSubTaskInitInput): StoredSubTask {
    return this.options.hubStore.createSubTask({
      workGroupId: input.workGroupId, issueNumber: input.issueNumber, projectId: input.projectId,
      state: input.initialState ?? "queued", preHaltState: null, prNumber: null, headSha: null,
      haltedReason: null, updatedAt: this.now().toISOString(),
    });
  }

  getSubTask(workGroupId: WorkGroupId, issueNumber: number): StoredSubTask | null { return this.options.hubStore.getSubTask(workGroupId, issueNumber); }

  initLiaison(projectId: ProjectId): StoredLiaison {
    return this.options.hubStore.ensureLiaison({
      projectId, state: "active", preHaltState: null, queueHalted: false, haltedReason: null, updatedAt: this.now().toISOString(),
    });
  }

  getLiaison(projectId: ProjectId): StoredLiaison | null { return this.options.hubStore.getLiaison(projectId); }

  async disbandWorkGroup(workGroupId: WorkGroupId): Promise<void> {
    const wg = this.options.hubStore.getWorkGroup(workGroupId);
    if (wg === null) return;
    this.options.hubStore.appendEvent({
      eventId: `disband:${workGroupId}:${randomBytes(6).toString("hex")}`, sourceKey: null,
      queueKey: `wg:${workGroupId}`, layer: "work_group", triggerEvent: "work_group_disbanded",
      projectId: wg.projectId, workGroupId, issueNumber: wg.issueNumber,
      subjectKey: workGroupId, payload: {}, createdAt: this.now().toISOString(),
    });
    if (this.isGateOpen()) await this.drain();
  }

  registerRole(input: HubRoleRegistrationInput): StoredHubRole {
    return upsertRegisteredRole({ hubStore: this.options.hubStore, limits: this.options.limits, input, nowDate: this.now() });
  }

  getRole(roleSlotKey: string): StoredHubRole | null { return this.options.hubStore.getRole(roleSlotKey); }
  getRoleByAgentId(agentId: AgentId): StoredHubRole | null { return this.options.hubStore.getRoleByAgentId(agentId); }

  async resetRoleBreaker(params: {
    readonly roleSlotKey: string;
    readonly extendTimeoutMs?: number;
    readonly resetRuleScopeKeys?: readonly string[];
  }): Promise<void> {
    const role = this.options.hubStore.getRole(params.roleSlotKey);
    if (role === null) return;
    this.options.hubStore.appendEvent({
      eventId: `reset:${params.roleSlotKey}:${randomBytes(6).toString("hex")}`, sourceKey: null,
      queueKey: role.workGroupId !== null ? `wg:${role.workGroupId}` : `proj:${role.projectId}`,
      layer: role.workGroupId !== null ? "work_group" : "liaison", triggerEvent: "owner_breaker_reset",
      projectId: role.projectId, workGroupId: role.workGroupId, issueNumber: role.issueNumber,
      subjectKey: params.roleSlotKey,
      payload: {
        roleSlotKey: params.roleSlotKey,
        ...(params.extendTimeoutMs !== undefined ? { extendTimeoutMs: params.extendTimeoutMs } : {}),
        ...(params.resetRuleScopeKeys !== undefined ? { resetRuleScopeKeys: [...params.resetRuleScopeKeys] } : {}),
      },
      createdAt: this.now().toISOString(),
    });
    if (this.isGateOpen()) await this.drain();
  }

  resetRuleCounters(scopeKey: string): void { this.options.hubStore.resetRuleTriggerCounts(scopeKey); }

  async handleEvent(event: HubEventInput): Promise<StoredHubEvent | null> {
    if (!isRegisteredHubTriggerEvent(event.triggerEvent)) {
      throw new Error(`Unregistered hub trigger event "${String(event.triggerEvent)}"`);
    }
    const layer = event.layer ?? (event.workGroupId === null ? "liaison" : "work_group");
    const queueKey = event.workGroupId !== null ? `wg:${event.workGroupId}` : `proj:${event.projectId}`;
    const appended = this.options.hubStore.appendEvent({
      eventId: event.eventId, sourceKey: event.sourceKey ?? null, queueKey, layer,
      triggerEvent: event.triggerEvent, projectId: event.projectId, workGroupId: event.workGroupId,
      issueNumber: event.issueNumber, subjectKey: event.subjectKey ?? event.eventId,
      payload: event.payload ?? {}, createdAt: this.now().toISOString(),
    });
    if (this.isGateOpen()) await this.drain();
    return appended.event;
  }

  async handleHerdrSignal(signal: HubHerdrLiveSignal): Promise<void> {
    applyHerdrSignalToWatermark(this.options.hubStore, signal, this.now().toISOString());
    if (this.isGateOpen()) await this.drain();
  }

  listPendingInboxForSlot(roleSlotKey: string): readonly HubInboxMessage[] { return this.options.hubStore.listPendingInboxForSlot(roleSlotKey); }
  discardInboxForSlot(params: { readonly roleSlotKey: string; readonly releaseWakeLocks: boolean }): number { return this.options.hubStore.discardInboxForSlot(params); }

  armTaskAlarm(input: HubArmAlarmInput): StoredHubAlarm {
    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const durationMs = input.durationMs ?? this.options.limits.stuckAlarmMs;
    const layer = input.layer ?? (input.workGroupId === null ? "liaison" : "work_group");
    const saved = this.options.hubStore.upsertArmedAlarm({
      alarmKey: input.alarmKey, layer, projectId: input.projectId, workGroupId: input.workGroupId,
      issueNumber: input.issueNumber, roleSlotKey: input.roleSlotKey, armedAt: nowIso,
      dueAt: new Date(nowDate.getTime() + durationMs).toISOString(), durationMs,
      baselineStatusChangedMs: input.baseline?.statusChangedAtMs ?? nowDate.getTime(),
      baselineScreenDigest: input.baseline?.screenDigest ?? null,
      baselineConversationWriteMs: input.baseline?.conversationLastWriteMs ?? null,
      updatedAt: nowIso,
    });
    this.executor.syncSingleTimer();
    return saved;
  }

  cancelTaskAlarm(alarmKey: string): boolean {
    const ok = this.options.hubStore.cancelAlarm(alarmKey, this.now().toISOString());
    this.executor.syncSingleTimer();
    return ok;
  }

  listArmedAlarms(): readonly StoredHubAlarm[] { return this.options.hubStore.listArmedAlarms(); }
  listAlerts(filter?: ListHubAlertsFilter): readonly HubAlert[] { return this.options.hubStore.listHubAlerts(filter); }
  resolveAlert(alertId: HubAlertId): boolean { return this.options.hubStore.resolveHubAlert(alertId, this.now().toISOString()); }
}

export function createHubService(options: CreateHubServiceOptions): HubService {
  return new HubServiceImpl(options);
}
