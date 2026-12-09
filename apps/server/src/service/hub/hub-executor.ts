import type { AgentId, HubAlert } from "@orca-board/contract";
import type { ServerLogger } from "../../adapters/logger.ts";
import type { HubStoragePort, StoredHubAlarm, StoredHubRole } from "../../adapters/sqlite-hub-types.ts";
import { runDueActionProviders, selectEarliestDueIso, type HubExecutorActionProvider } from "./executor/action-providers.ts";
import { executeRespawnRoleAction, runDueRetiringStops } from "./executor/role-slot-retiring.ts";
import { executeAlarmProbeAction, executeStopRoleAction, isSimulatedKillError, type ActionOutcome } from "./hub-executor-actions.ts";
import { executeInFlightWakeConfirm, executeWakeSlot, type HubTripRoleSlotInTxInput, type WakeExecContext } from "./hub-executor-wake.ts";
import type { HubTestSabotage } from "./hub-service-types.ts";
import type {
  HubBoardPushPort, HubFactProbePort, HubLimitsConfig, HubRoleRuntimePort,
  HubTimerHandle, HubTimerScheduler, HubTransitionRule,
} from "./hub-types.ts";

const DEFAULT_MAX_ACTION_RETRIES = 3;
const DEFAULT_RETRY_BASE_MS = 1_000;

export interface HubExecutorOptions {
  readonly hubStore: HubStoragePort;
  readonly runtime: HubRoleRuntimePort;
  readonly factProbe: HubFactProbePort;
  readonly limits: HubLimitsConfig;
  readonly rules: readonly HubTransitionRule[];
  readonly logger: ServerLogger;
  readonly now: () => Date;
  readonly scheduler: HubTimerScheduler;
  readonly actionProviders?: readonly HubExecutorActionProvider[];
  readonly boardPush?: HubBoardPushPort;
  readonly testSabotage?: HubTestSabotage;
  readonly isGateOpen: () => boolean;
  readonly getDesiredReconcileRound: () => number;
  readonly tripRoleSlotInTx: (params: HubTripRoleSlotInTxInput) => void;
  readonly onPermanentRespawnFailureInTx?: (params: {
    readonly roleSlotKey: string;
    readonly maxRetries: number;
    readonly nowIso: string;
  }) => void;
  readonly onEventsAppended: () => Promise<void>;
}

export interface ExecutorPassResult {
  readonly stoppedRoles: readonly string[];
  readonly wokenSlots: readonly string[];
  readonly probedAlarms: readonly string[];
}

function collectSettledKeys(
  results: readonly PromiseSettledResult<{ readonly key: string; readonly outcome: ActionOutcome }>[],
): string[] {
  const succeeded: string[] = [];
  for (const res of results) {
    if (res.status === "rejected") {
      if (isSimulatedKillError(res.reason)) throw res.reason;
      continue;
    }
    if (res.value.outcome.ok) succeeded.push(res.value.key);
  }
  return succeeded;
}

export class HubExecutor {
  private readonly options: HubExecutorOptions;
  private readonly actionProviders: readonly HubExecutorActionProvider[];
  private readonly inFlightSlots = new Set<string>();
  private readonly inFlightRetiring = new Set<string>();
  private readonly inFlightProbes = new Set<string>();
  private readonly inFlightProviders = new Set<HubExecutorActionProvider>();
  private readonly activeTasks = new Set<Promise<unknown>>();
  private singleTimer: HubTimerHandle | null = null;
  private stopped = false;

  constructor(options: HubExecutorOptions) {
    this.options = options;
    this.actionProviders = options.actionProviders ?? [];
  }

  private maxRetries(): number { return this.options.limits.maxActionRetries ?? DEFAULT_MAX_ACTION_RETRIES; }
  private retryBaseMs(): number { return this.options.limits.actionRetryBaseMs ?? DEFAULT_RETRY_BASE_MS; }
  private probeTimeoutMs(): number { return this.options.limits.probeTimeoutMs ?? this.options.limits.reconcileTimeoutMs; }

  private wakeCtx(): WakeExecContext {
    return {
      hubStore: this.options.hubStore, runtime: this.options.runtime, logger: this.options.logger,
      rules: this.options.rules, maxRetries: this.maxRetries(), retryBaseMs: this.retryBaseMs(), now: this.options.now,
      ...(this.options.testSabotage !== undefined ? { testSabotage: this.options.testSabotage } : {}),
      tripRoleSlotInTx: this.options.tripRoleSlotInTx,
      pushAlerts: (alerts) => { this.pushBoardUpdates(alerts); },
    };
  }

  private trackTask<T>(promise: Promise<T>): Promise<T> {
    this.activeTasks.add(promise);
    return promise.finally(() => { this.activeTasks.delete(promise); });
  }

  async waitForIdle(): Promise<void> {
    while (this.activeTasks.size > 0) {
      await Promise.allSettled([...this.activeTasks]);
    }
  }

  private isStopped(): boolean { return this.stopped; }
  close(): void { this.stopped = true; this.clearSingleTimer(); }
  reopen(): void { this.stopped = false; }

  clearSingleTimer(): void {
    if (this.singleTimer !== null) {
      this.singleTimer.cancel();
      this.singleTimer = null;
    }
  }

  syncSingleTimer(): void {
    this.clearSingleTimer();
    if (this.stopped || !this.options.isGateOpen()) return;
    const earliestIso = selectEarliestDueIso(
      this.options.hubStore.getEarliestWakeupDueIso(),
      this.actionProviders,
    );
    if (earliestIso === null) return;
    const delayMs = Math.max(0, Date.parse(earliestIso) - this.options.now().getTime());
    this.singleTimer = this.options.scheduler.scheduleOnce(delayMs, () => {
      this.singleTimer = null;
      if (this.stopped || !this.options.isGateOpen()) return;
      void this.trackTask(this.runPass()).catch((err: unknown) => {
        this.options.logger.error(
          isSimulatedKillError(err) ? "hub_executor_timer_pass_killed" : "hub_executor_timer_pass_failed",
          { error: err },
        );
      });
    });
  }

  pushBoardUpdates(emittedAlerts: readonly HubAlert[]): void {
    if (this.options.boardPush === undefined) return;
    for (const alert of emittedAlerts) this.options.boardPush.onAlert?.(alert);
    if (this.options.boardPush.onStateSnapshot !== undefined) {
      const workGroups = this.options.hubStore.listWorkGroups();
      const subTasks = workGroups.flatMap((wg) => this.options.hubStore.listSubTasks(wg.workGroupId));
      this.options.boardPush.onStateSnapshot({
        workGroups, subTasks, roles: this.options.hubStore.listRoles(),
        alarms: this.options.hubStore.listArmedAlarms(),
      });
    }
  }

  private isSlotReadyForAction(role: StoredHubRole): boolean {
    if (this.inFlightSlots.has(role.roleSlotKey) || role.actionRetryCount >= this.maxRetries()) return false;
    return role.nextActionRetryAt === null || Date.parse(role.nextActionRetryAt) <= this.options.now().getTime();
  }

  private async runSlotActionBatch<T>(
    items: readonly T[],
    getSlotKey: (item: T) => string,
    work: (item: T) => Promise<ActionOutcome>,
  ): Promise<string[]> {
    if (items.length === 0) return [];
    const settled = await Promise.allSettled(
      items.map((item) => {
        const slotKey = getSlotKey(item);
        return this.trackTask((async () => {
          this.inFlightSlots.add(slotKey);
          try {
            return { key: slotKey, outcome: await work(item) };
          } finally {
            this.inFlightSlots.delete(slotKey);
          }
        })());
      }),
    );
    return collectSettledKeys(settled);
  }

  private runPendingStops(): Promise<string[]> {
    const candidates = this.options.hubStore.listRolesNeedingStop().filter((r) => this.isSlotReadyForAction(r));
    return this.runSlotActionBatch(candidates, (r) => r.roleSlotKey, (role) =>
      executeStopRoleAction({
        hubStore: this.options.hubStore, runtime: this.options.runtime, logger: this.options.logger,
        role, maxRetries: this.maxRetries(), retryBaseMs: this.retryBaseMs(), now: this.options.now,
      }),
    );
  }

  private runPendingRetiringStops(): Promise<void> {
    return runDueRetiringStops({
      hubStore: this.options.hubStore, runtime: this.options.runtime, logger: this.options.logger,
      inFlightRetiring: this.inFlightRetiring, retryBaseMs: this.retryBaseMs(),
      now: this.options.now, trackTask: (p) => this.trackTask(p),
    });
  }

  private async runPendingRespawns(): Promise<void> {
    const candidates = this.options.hubStore.listRolesNeedingRespawn().filter((r) => this.isSlotReadyForAction(r));
    const warnMs = this.options.limits.concurrencyWaitWarnMs;
    await this.runSlotActionBatch(candidates, (r) => r.roleSlotKey, (role) =>
      executeRespawnRoleAction({
        hubStore: this.options.hubStore, runtime: this.options.runtime, logger: this.options.logger,
        role, maxRetries: this.maxRetries(), retryBaseMs: this.retryBaseMs(), stuckAlarmMs: this.options.limits.stuckAlarmMs,
        ...(warnMs !== undefined ? { concurrencyWaitWarnMs: warnMs } : {}),
        ...(this.options.onPermanentRespawnFailureInTx !== undefined
          ? { onPermanentRespawnFailureInTx: this.options.onPermanentRespawnFailureInTx }
          : {}),
        pushAlerts: (alerts) => { this.pushBoardUpdates(alerts); }, now: this.options.now,
      }),
    );
  }

  private runInFlightWakeConfirms(): Promise<string[]> {
    const byWake = new Map<string, { readonly roleSlotKey: string; readonly wakeId: string; readonly isSent: boolean; readonly targetAgentId: AgentId | null }>();
    for (const msg of this.options.hubStore.listDispatchingInbox()) {
      if (msg.wakeId === null || this.inFlightSlots.has(msg.roleSlotKey)) continue;
      const prev = byWake.get(msg.wakeId);
      byWake.set(msg.wakeId, {
        roleSlotKey: msg.roleSlotKey, wakeId: msg.wakeId,
        isSent: (prev?.isSent ?? false) || msg.status === "sent",
        targetAgentId: prev?.targetAgentId ?? msg.targetAgentId,
      });
    }
    return this.runSlotActionBatch([...byWake.values()], (item) => item.roleSlotKey, (item) =>
      executeInFlightWakeConfirm(this.wakeCtx(), item),
    );
  }

  private runPendingWakes(): Promise<string[]> {
    if (this.options.testSabotage?.dropAllWakes === true || !this.options.isGateOpen()) return Promise.resolve([]);
    const slots = this.options.hubStore.listRoleSlotsWithPendingInbox().filter((s) => !this.inFlightSlots.has(s));
    return this.runSlotActionBatch(slots, (slotKey) => slotKey, (slotKey) =>
      executeWakeSlot(this.wakeCtx(), slotKey),
    );
  }

  private isAlarmDueAndReady(alarm: StoredHubAlarm, nowMs: number): boolean {
    if (this.inFlightProbes.has(alarm.alarmKey)) return false;
    if (this.options.testSabotage?.abandonProbeOnFailure === true && alarm.probeRetryCount >= this.maxRetries()) {
      return false;
    }
    if (Date.parse(alarm.nextProbeAt ?? alarm.dueAt) > nowMs) return false;
    const queueHalted = alarm.workGroupId !== null
      ? this.options.hubStore.getWorkGroup(alarm.workGroupId)?.queueHalted === true
      : this.options.hubStore.getLiaison(alarm.projectId)?.queueHalted === true;
    return !queueHalted;
  }

  private async runDueProbes(nowMs: number): Promise<string[]> {
    if (this.options.testSabotage?.dropAllProbes === true || !this.options.isGateOpen()) return [];
    const due = this.options.hubStore.listArmedAlarms().filter((a) => this.isAlarmDueAndReady(a, nowMs));
    if (due.length === 0) return [];
    const settled = await Promise.allSettled(
      due.map((alarm) =>
        this.trackTask((async () => {
          const role = this.options.hubStore.getRole(alarm.roleSlotKey);
          if (role === null) return { key: alarm.alarmKey, outcome: { ok: false as const, reason: "missing_role" } };
          this.inFlightProbes.add(alarm.alarmKey);
          try {
            const outcome = await executeAlarmProbeAction({
              hubStore: this.options.hubStore, factProbe: this.options.factProbe, logger: this.options.logger,
              alarm, role, probeTimeoutMs: this.probeTimeoutMs(), maxRetries: this.maxRetries(),
              retryBaseMs: this.retryBaseMs(), now: this.options.now,
              isStopped: () => this.stopped, isGateOpen: this.options.isGateOpen,
              getDesiredRound: this.options.getDesiredReconcileRound,
              ...(this.options.testSabotage?.abandonProbeOnFailure === true ? { abandonOnFailure: true } : {}),
            });
            return { key: alarm.alarmKey, outcome };
          } finally {
            this.inFlightProbes.delete(alarm.alarmKey);
          }
        })()),
      ),
    );
    return collectSettledKeys(settled);
  }

  private runExternalActionProviders(nowMs: number): Promise<void> {
    return runDueActionProviders({
      providers: this.actionProviders, inFlight: this.inFlightProviders, nowMs,
      isStopped: () => this.stopped, isGateOpen: this.options.isGateOpen,
      trackTask: (promise) => this.trackTask(promise), logger: this.options.logger,
    });
  }

  private async drainFollowUpWakes(wokenSlots: string[]): Promise<void> {
    for (let round = 0; round < 6 && !this.isStopped() && this.options.isGateOpen(); round += 1) {
      if (this.options.hubStore.listPendingQueueKeys().length > 0) {
        await this.options.onEventsAppended();
        if (this.isStopped()) return;
      }
      await this.runPendingRespawns();
      if (this.isStopped()) return;
      const more = await this.runPendingWakes();
      if (more.length === 0) break;
      wokenSlots.push(...more);
    }
  }

  async runPass(): Promise<ExecutorPassResult> {
    if (this.isStopped() || !this.options.isGateOpen()) return { stoppedRoles: [], wokenSlots: [], probedAlarms: [] };
    const stoppedRoles = await this.runPendingStops();
    if (this.isStopped()) return { stoppedRoles, wokenSlots: [], probedAlarms: [] };
    await this.runPendingRetiringStops();
    if (this.isStopped()) return { stoppedRoles, wokenSlots: [], probedAlarms: [] };
    await this.runPendingRespawns();
    if (this.isStopped()) return { stoppedRoles, wokenSlots: [], probedAlarms: [] };
    const confirmedWakes = await this.runInFlightWakeConfirms();
    if (this.isStopped()) return { stoppedRoles, wokenSlots: confirmedWakes, probedAlarms: [] };
    const [probedAlarms, wokenSlots] = await Promise.all([this.runDueProbes(this.options.now().getTime()), this.runPendingWakes()]);
    wokenSlots.push(...confirmedWakes);
    if (this.isStopped()) return { stoppedRoles, wokenSlots, probedAlarms };
    if (this.actionProviders.length > 0) await this.runExternalActionProviders(this.options.now().getTime());
    if (this.isStopped()) return { stoppedRoles, wokenSlots, probedAlarms };
    await this.drainFollowUpWakes(wokenSlots);
    if (this.isStopped()) return { stoppedRoles, wokenSlots, probedAlarms };
    stoppedRoles.push(...(await this.runPendingStops()));
    if (!this.isStopped()) await this.runPendingRetiringStops();
    if (!this.isStopped()) this.syncSingleTimer();
    return { stoppedRoles, wokenSlots, probedAlarms };
  }
}
