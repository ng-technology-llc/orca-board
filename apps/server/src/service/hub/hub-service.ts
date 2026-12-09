import type { ServerLogger } from "../../adapters/logger.ts";
import type { HubStoragePort } from "../../adapters/sqlite-hub-types.ts";
import type { HubExecutorActionProvider } from "./executor/action-providers.ts";
import type { FastLaneHubOptions } from "./fast-lane/fast-lane-types.ts";
import { buildFastLaneHubWiring, type FastLaneHubWiring } from "./fast-lane/fast-lane-wiring.ts";
import { HubExecutor } from "./hub-executor.ts";
import { emitDroppedInboxAuditLogs } from "./hub-inbox-validity.ts";
import { buildHubEffectHandlers } from "./hub-service-helpers.ts";
import type { HubLiveUnsubscribe, HubService, HubTestSabotage } from "./hub-service-types.ts";
import {
  createNodeTimerScheduler,
  type HubBoardPushPort,
  type HubEventInput,
  type HubExternalSnapshotPort,
  type HubFactProbePort,
  type HubHerdrLiveSignal,
  type HubLimitsConfig,
  type HubReconcileReport,
  type HubRoleRuntimePort,
  type HubRuleAppliedCallback,
  type HubRuleEffectHandlers,
  type HubTimerScheduler,
  type HubTransitionRule,
} from "./hub-types.ts";
import { DEFAULT_HUB_RULES, assertValidHubRules, type HubRuleSccGraph } from "./hub-wake-rules.ts";
import {
  commitReconcileBaselineInTx,
  runHubProcessingLoopSync,
  stopWorkGroupForPermanentRespawnFailureInTx,
  tripRoleSlotInTx,
  type HubStateWritePort,
} from "./processor/index.ts";
import { createHubEntityFacade, type HubEntityFacade } from "./service/hub-entity-facade.ts";
import { executeHubReconcileRound } from "./service/hub-reconcile-runner.ts";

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
  readonly fastLane?: FastLaneHubOptions;
  readonly testSabotage?: HubTestSabotage;
  readonly subscribeLiveSources?: (handlers: {
    readonly onEvent: (event: HubEventInput) => Promise<void>;
    readonly onHerdrSignal: (signal: HubHerdrLiveSignal) => Promise<void>;
  }) => Promise<HubLiveUnsubscribe | undefined> | HubLiveUnsubscribe | undefined;
}

export type { HubLiveUnsubscribe, HubService };

class HubServiceRuntime {
  readonly ruleGraph: HubRuleSccGraph;
  readonly facade: HubEntityFacade;
  readonly fastLaneWiring: FastLaneHubWiring;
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
    this.fastLaneWiring = buildFastLaneHubWiring({
      hubStore: options.hubStore,
      baseRules: options.rules ?? DEFAULT_HUB_RULES,
      customRulesProvided: options.rules !== undefined,
      baseActionProviders: options.actionProviders ?? [],
      baseOnRuleAppliedInTx: options.onRuleAppliedInTx,
      fastLane: options.fastLane,
      now: this.now,
      processSyncAndSchedule: async () => {
        if (!this.isGateOpen()) return;
        await this.runProcessingAndPush();
        this.executor.syncSingleTimer();
      },
    });
    this.rules = this.fastLaneWiring.rules;
    this.effectHandlers = buildHubEffectHandlers(options.hubStore, options.limits, options.effectHandlers);
    this.ruleGraph = assertValidHubRules(this.rules, { effectHandlers: this.effectHandlers });

    const meta = options.hubStore.getReconcileMeta();
    this.desiredRound = meta.desiredRound;
    this.completedRound = meta.completedRound;

    this.executor = new HubExecutor({
      hubStore: options.hubStore,
      runtime: options.runtime,
      factProbe: options.factProbe,
      limits: options.limits,
      rules: this.rules,
      logger: options.logger,
      now: this.now,
      scheduler: options.scheduler ?? createNodeTimerScheduler(),
      ...(this.fastLaneWiring.actionProviders.length > 0
        ? { actionProviders: this.fastLaneWiring.actionProviders }
        : {}),
      ...(options.boardPush !== undefined ? { boardPush: options.boardPush } : {}),
      ...(options.testSabotage !== undefined ? { testSabotage: options.testSabotage } : {}),
      isGateOpen: () => this.isGateOpen(),
      getDesiredReconcileRound: () => this.desiredRound,
      tripRoleSlotInTx: (p) => {
        tripRoleSlotInTx(
          {
            hubStore: options.hubStore,
            stateWriter: options.stateWriter,
            rules: this.rules,
            limits: options.limits,
            nowIso: p.nowIso,
            emittedAlerts: p.emittedAlerts,
          },
          p,
        );
      },
      onPermanentRespawnFailureInTx: (p) => {
        this.handlePermanentRespawnFailure(p);
      },
      onEventsAppended: async () => {
        await this.runProcessingAndPush();
      },
    });

    this.facade = createHubEntityFacade({
      hubStore: options.hubStore,
      limits: options.limits,
      logger: options.logger,
      now: this.now,
      isGateOpen: () => this.isGateOpen(),
      drain: () => this.drain(),
      syncSingleTimer: () => {
        this.executor.syncSingleTimer();
      },
    });
  }

  private handlePermanentRespawnFailure(params: {
    readonly roleSlotKey: string;
    readonly maxRetries: number;
    readonly nowIso: string;
  }): void {
    const res = stopWorkGroupForPermanentRespawnFailureInTx({
      hubStore: this.options.hubStore,
      stateWriter: this.options.stateWriter,
      effectHandlers: this.effectHandlers,
      ...params,
    });
    if (res.droppedInboxEntries.length > 0) {
      emitDroppedInboxAuditLogs(this.options.logger, res.droppedInboxEntries, params.nowIso);
    }
    if (res.emittedAlerts.length > 0) {
      this.executor.pushBoardUpdates(res.emittedAlerts);
    }
  }

  private isGateOpen(): boolean {
    return !this.stopped && this.desiredRound > 0 && this.completedRound >= this.desiredRound;
  }

  isReconciling(): boolean {
    return this.desiredRound > this.completedRound;
  }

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
      onEvent: async (ev) => {
        await this.facade.handleEvent(ev);
      },
      onHerdrSignal: async (sig) => {
        await this.facade.handleHerdrSignal(sig);
      },
    });
    const cleanup = typeof unsub === "function" ? unsub : null;
    if (this.stopped && cleanup !== null) {
      await cleanup();
      return;
    }
    this.unsubscribeLive = cleanup;
  }

  private runProcessingAndPush(): Promise<number> {
    if (!this.isGateOpen()) return Promise.resolve(0);
    const nowIso = this.now().toISOString();
    const res = runHubProcessingLoopSync({
      hubStore: this.options.hubStore,
      stateWriter: this.options.stateWriter,
      rules: this.rules,
      limits: this.options.limits,
      nowIso,
      effectHandlers: this.effectHandlers,
      fastLaneAutoMergeEnabled: this.fastLaneWiring.autoMergeEnabled,
      ...(this.fastLaneWiring.onRuleAppliedInTx !== undefined
        ? { onRuleAppliedInTx: this.fastLaneWiring.onRuleAppliedInTx }
        : {}),
      ...(this.options.testSabotage !== undefined ? { testSabotage: this.options.testSabotage } : {}),
    });
    if (res.droppedInboxEntries.length > 0) {
      emitDroppedInboxAuditLogs(this.options.logger, res.droppedInboxEntries, nowIso);
    }
    const workDone = res.processedEvents + res.processedWatermarks;
    if (res.emittedAlerts.length > 0 || workDone > 0) {
      this.executor.pushBoardUpdates(res.emittedAlerts);
    }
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
    const run = this.reconcileTail.then(() =>
      executeHubReconcileRound(
        {
          hubStore: this.options.hubStore,
          runtime: this.options.runtime,
          externalSnapshot: this.options.externalSnapshot,
          limits: this.options.limits,
          logger: this.options.logger,
          now: this.now,
          ...(this.options.testSabotage !== undefined ? { testSabotage: this.options.testSabotage } : {}),
          isStopped: () => this.stopped,
          getDesiredRound: () => this.desiredRound,
          setCompletedRound: (round) => {
            this.completedRound = round;
          },
          subscribeLiveFresh: () => this.subscribeLiveFresh(),
          detachLiveSubscription: () => this.detachLiveSubscription(),
          waitForExecutorIdle: () => this.executor.waitForIdle(),
          commitBaselineInTx: (p) =>
            commitReconcileBaselineInTx({
              hubStore: this.options.hubStore,
              stateWriter: this.options.stateWriter,
              rules: this.rules,
              limits: this.options.limits,
              ...p,
              ...(this.options.testSabotage !== undefined
                ? { testSabotage: this.options.testSabotage }
                : {}),
            }),
          pushBoardUpdates: (alerts) => {
            this.executor.pushBoardUpdates(alerts);
          },
          runProcessingAndPush: () => this.runProcessingAndPush(),
          runExecutorPass: () => this.executor.runPass(),
          drain: () => this.drain(),
        },
        targetRound,
        detachOnFailure,
      ),
    );
    this.reconcileTail = run.then(
      () => undefined,
      (err: unknown) => {
        this.options.logger.error("hub_reconcile_round_failed", { targetRound, error: err });
      },
    );
    return run;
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
}

export function createHubService(options: CreateHubServiceOptions): HubService {
  const runtime = new HubServiceRuntime(options);
  return {
    ruleGraph: runtime.ruleGraph,
    start: () => runtime.start(),
    reconcileAfterReconnect: () => runtime.reconcileAfterReconnect(),
    stop: () => runtime.stop(),
    isReconciling: () => runtime.isReconciling(),
    drain: () => runtime.drain(),
    ...runtime.facade,
    ...runtime.fastLaneWiring.methods,
  };
}
