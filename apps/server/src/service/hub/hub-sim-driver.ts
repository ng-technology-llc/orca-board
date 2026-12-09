import type { DatabaseSync } from "node:sqlite";
import { AgentIdSchema, TerminalIdSchema, type AgentId, type HubAlert, type WorkGroupId } from "@orca-board/contract";
import { createSqliteHubBundle } from "../../adapters/sqlite-hub-store.ts";
import type { HubStoragePort } from "../../adapters/sqlite-hub-types.ts";
import type { HubTestSabotage } from "./hub-service-types.ts";
import { createHubService, type HubService } from "./hub-service.ts";
import {
  CommitCrashController,
  SimulatedProcessKillError,
  wrapHubStoreWithCrashHook,
} from "./hub-sim-crash-store.ts";
import { SIM_IDS, SimClock, cloneDbAcrossCrash, createClonedMigratedDb, createDefaultFaultState, makeTerminalState, seedSimHubEntities, toFactSnapshot, toHerdrSnapshot, type FakeGitHubWorkItem, type FakeTerminalState, type SimFaultState } from "./hub-sim-env.ts";
import { checkHubMatchesShadowState } from "./hub-sim-drop-check.ts";
import { createShadowAuditingLogger, wrapHubWithShadow, type SimDropAudit } from "./hub-sim-shadow-helpers.ts";
import {
  assertFinalLivenessInvariants, assertStepInvariants, auditWakeImmediately,
  type ExpectedMatchedEvent, type InvariantViolation, type SimWakeAudit,
} from "./hub-sim-invariants.ts";
import { SimShadowModel } from "./hub-sim-shadow.ts";
import type {
  HubEventInput, HubHerdrLiveSignal, HubLimitsConfig, HubRoleRuntimePort,
  HubRuleAppliedCallback, HubRuleEffectHandlers, HubTransitionRule,
} from "./hub-types.ts";
import { DEFAULT_HUB_RULES, buildRoleSlotKey } from "./hub-wake-rules.ts";

export type { InvariantViolation, SimWakeAudit };

export const SIM_LIMITS: HubLimitsConfig = {
  stuckAlarmMs: 30_000, maxWakesPerRole: 6, roleTimeoutMs: 600_000,
  maxBypassTurnsPerRole: 2, reconcileTimeoutMs: 5_000, maxActionRetries: 3, actionRetryBaseMs: 500,
};

export const SIM_SLOTS = {
  wg1Worker: buildRoleSlotKey({ projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, role: "worker" }),
  wg1Verifier: buildRoleSlotKey({ projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, role: "verifier" }),
  wg1Auditor: buildRoleSlotKey({ projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, role: "auditor" }),
  wg1Diagnostician: buildRoleSlotKey({ projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, role: "diagnostician" }),
  wg1Planner: buildRoleSlotKey({ projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, role: "planner" }),
  wg2Worker: buildRoleSlotKey({ projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg2, issueNumber: 102, role: "worker" }),
  liaison: buildRoleSlotKey({ projectId: SIM_IDS.projectId, workGroupId: null, issueNumber: null, role: "liaison" }),
} as const;

export interface HubSimWorldOptions {
  readonly rules?: readonly HubTransitionRule[];
  readonly onRuleAppliedInTx?: HubRuleAppliedCallback;
  readonly effectHandlers?: HubRuleEffectHandlers;
  readonly testSabotage?: HubTestSabotage;
  readonly omitStateWriterWrap?: boolean;
}

export class HubSimWorld {
  readonly clock = new SimClock();
  readonly faults: SimFaultState = createDefaultFaultState();
  readonly crashController = new CommitCrashController();
  readonly terminals = new Map<AgentId, FakeTerminalState>();
  readonly githubItems = new Map<WorkGroupId, FakeGitHubWorkItem>();
  readonly wakeAudit: SimWakeAudit[] = [];
  readonly boardAlerts: HubAlert[] = [];
  readonly violations: InvariantViolation[] = [];
  readonly readLockKeys = new Set<string>();
  readonly expectedEvents: ExpectedMatchedEvent[] = [];
  readonly stopCalls: AgentId[] = [];
  readonly shadow: SimShadowModel;

  db: DatabaseSync;
  repo: HubStoragePort;
  stateWriter: ReturnType<typeof createSqliteHubBundle>["stateWriter"];
  hub: HubService;
  herdrSeq = 10;
  factProbeCalls = 0;
  respawnCalls = 0;
  herdrSnapshotGate: (() => Promise<void>) | null = null;
  factProbeGate: (() => Promise<void>) | null = null;
  dispatchWakeGate: (() => Promise<void>) | null = null;
  confirmWakeReadGate: (() => Promise<void>) | null = null;
  failConfirmWakeRead = false;
  liveHandlers: {
    readonly onEvent: (event: HubEventInput) => Promise<void>;
    readonly onHerdrSignal: (signal: HubHerdrLiveSignal) => Promise<void>;
  } | null = null;
  private readonly deadDbs: DatabaseSync[] = [];
  private readonly rules: readonly HubTransitionRule[];
  private readonly onRuleAppliedInTx: HubRuleAppliedCallback | undefined;
  private readonly effectHandlers: HubRuleEffectHandlers | undefined;
  private readonly testSabotage: HubTestSabotage | undefined;
  private readonly omitStateWriterWrap: boolean;

  constructor(options: HubSimWorldOptions = {}) {
    this.rules = options.rules ?? DEFAULT_HUB_RULES; this.onRuleAppliedInTx = options.onRuleAppliedInTx;
    this.effectHandlers = options.effectHandlers; this.testSabotage = options.testSabotage;
    this.omitStateWriterWrap = options.omitStateWriterWrap === true;
    this.shadow = new SimShadowModel(this.rules, SIM_LIMITS, this.testSabotage);
    this.db = createClonedMigratedDb();
    const wrapped = this.createBundleWithHooks(this.db);
    this.repo = wrapped.hubStore; this.stateWriter = wrapped.stateWriter;
    this.seedTerminalsAndGitHub(); this.hub = this.buildHub();
    seedSimHubEntities(this.hub, this.terminals);
  }

  private createBundleWithHooks(db: DatabaseSync) {
    const rawBundle = createSqliteHubBundle(db);
    return wrapHubStoreWithCrashHook(rawBundle, this.crashController, {
      omitStateWriterWrap: this.omitStateWriterWrap,
      hooks: {
        allocateCommitSeq: () => this.shadow.allocateCommitSeq(),
        onCommitBatch: (batch, commitSeq) => {
          this.shadow.applyCommittedBatch(batch, commitSeq, this.clock.nowMsValue());
          checkHubMatchesShadowState({ repo: rawBundle.hubStore, shadow: this.shadow, violations: this.violations });
        },
        onCommitKilled: (commitSeq) => { this.shadow.markCommitKilled(commitSeq); },
      },
    });
  }

  get dropAudit(): readonly SimDropAudit[] {
    return this.shadow.dropAudit;
  }

  private seedTerminalsAndGitHub(): void {
    const t0 = this.clock.nowMsValue();
    for (const id of [SIM_IDS.worker1, SIM_IDS.worker2, SIM_IDS.verifier1, SIM_IDS.auditor1, SIM_IDS.diagnostician1, SIM_IDS.planner1, SIM_IDS.liaison1]) {
      this.terminals.set(id, makeTerminalState(id, t0, "idle"));
    }
    this.githubItems.set(SIM_IDS.wg1, { projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, prNumber: 501, headSha: "aaaa111", ciStatus: "pending", prMerged: false });
    this.githubItems.set(SIM_IDS.wg2, { projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg2, issueNumber: 102, prNumber: 502, headSha: "bbbb222", ciStatus: "pending", prMerged: false });
  }

  private spawnReplacementTerminal(): { readonly agentId: AgentId; readonly terminalId: ReturnType<typeof TerminalIdSchema.parse>; readonly initialTurn: number } {
    this.respawnCalls += 1;
    const idStr = `m1:sim-respawn-${String(this.respawnCalls)}`;
    const agentId = AgentIdSchema.parse(idStr);
    const terminalId = TerminalIdSchema.parse(idStr);
    this.terminals.set(agentId, {
      agentId, terminalId, status: "idle", busy: false, alive: true, turn: 0,
      statusChangedAtMs: this.clock.nowMsValue(), screenDigest: `scr:respawn:${String(this.respawnCalls)}`,
      conversationLastWriteMs: this.clock.nowMsValue(), readWakeIds: new Set<string>(),
    });
    return { agentId, terminalId, initialTurn: 0 };
  }

  private createRuntimePort(): HubRoleRuntimePort {
    return {
      dispatchWake: async (batch) => {
        if (this.dispatchWakeGate !== null) { const g = this.dispatchWakeGate; this.dispatchWakeGate = null; await g(); }
        if (this.faults.failDispatchWake) throw new Error("SIM_DISPATCH_WAKE_FAILED");
        if (this.faults.deferDispatchWake) return { delivered: false, reason: "sim_deferred" };
        auditWakeImmediately({
          batch, repo: this.repo, rules: this.rules, isReconciling: this.hub.isReconciling(),
          readLockKeys: this.readLockKeys, violations: this.violations,
        });
        const wgState = batch.workGroupId !== null ? (this.repo.getWorkGroup(batch.workGroupId)?.state ?? null) : null;
        this.wakeAudit.push({
          atMs: this.clock.nowMsValue(), wakeId: batch.wakeId, roleSlotKey: batch.roleSlotKey,
          targetAgentId: batch.targetAgentId, role: batch.targetRole, workGroupId: batch.workGroupId,
          issueNumber: batch.issueNumber, wgStateAtWake: wgState, whileReconciling: this.hub.isReconciling(),
          ruleIds: batch.ruleIds, triggerEvents: batch.triggerEvents, lockKeys: batch.messages.map((m) => m.lockKey),
        });
        const term = this.terminals.get(batch.targetAgentId);
        if (term !== undefined && term.alive) {
          term.status = "working"; term.busy = true; term.turn += 1;
          term.statusChangedAtMs = this.clock.nowMsValue();
          term.conversationLastWriteMs = this.clock.nowMsValue();
          term.readWakeIds.add(batch.wakeId);
          for (const msg of batch.messages) this.readLockKeys.add(msg.lockKey);
        }
        if (this.faults.deliverWireThenCrashBeforeConfirm) {
          this.faults.deliverWireThenCrashBeforeConfirm = false;
          this.crashController.totalKillsTriggered += 1;
          throw new SimulatedProcessKillError(0, "after_wire_send_before_confirm");
        }
        return Promise.resolve({ delivered: true });
      },
      confirmWakeRead: async ({ agentId, wakeId }) => {
        if (this.confirmWakeReadGate !== null) { const g = this.confirmWakeReadGate; this.confirmWakeReadGate = null; await g(); }
        if (this.failConfirmWakeRead) throw new Error("SIM_CONFIRM_READ_SSH_GLITCH");
        const term = this.terminals.get(agentId);
        return Promise.resolve(term !== undefined && term.readWakeIds.has(wakeId));
      },
      stopRoleForBreaker: async (params) => {
        if (this.faults.failStopRole) throw new Error("SIM_STOP_ROLE_FAILED");
        this.stopCalls.push(params.agentId);
        const term = this.terminals.get(params.agentId);
        if (term !== undefined) { term.alive = false; term.busy = false; }
        return Promise.resolve();
      },
      respawnLostRole: (params) => {
        const spawned = this.spawnReplacementTerminal();
        this.shadow.recordRoleRespawned(params.roleSlotKey, spawned.agentId, spawned.initialTurn, this.clock.nowMsValue());
        return Promise.resolve({ kind: "spawned" as const, ...spawned });
      },
      getAgentRuntimeSnapshot: (agentId) => {
        const term = this.terminals.get(agentId);
        if (term === undefined || !term.alive) return null;
        return { agentId: term.agentId, terminalId: term.terminalId, status: term.status, busy: term.busy, turn: term.turn, statusChangedAtMs: term.statusChangedAtMs };
      },
    };
  }

  private buildHub(): HubService {
    const inner = createHubService({
      hubStore: this.repo, stateWriter: this.stateWriter, runtime: this.createRuntimePort(), limits: SIM_LIMITS,
      logger: createShadowAuditingLogger(this.shadow, () => this.clock.nowMsValue()),
      rules: this.rules, now: () => this.clock.now(), scheduler: this.clock,
      boardPush: { onAlert: (alert) => { this.boardAlerts.push(alert); } },
      ...(this.onRuleAppliedInTx !== undefined ? { onRuleAppliedInTx: this.onRuleAppliedInTx } : {}),
      ...(this.effectHandlers !== undefined ? { effectHandlers: this.effectHandlers } : {}),
      ...(this.testSabotage !== undefined ? { testSabotage: this.testSabotage } : {}),
      factProbe: {
        probeAgentFacts: async (params) => {
          this.factProbeCalls += 1;
          if (this.factProbeGate !== null) { const gate = this.factProbeGate; this.factProbeGate = null; await gate(); }
          if (this.faults.failFactProbe) throw new Error("SIM_FACT_PROBE_FAILED");
          return Promise.resolve(toFactSnapshot(this.terminals.get(params.agentId)));
        },
      },
      externalSnapshot: {
        fetchHerdrSnapshot: async () => {
          const shouldFail = this.faults.failHerdrSnapshot;
          if (this.herdrSnapshotGate !== null) { const gate = this.herdrSnapshotGate; this.herdrSnapshotGate = null; await gate(); }
          if (shouldFail) throw new Error("SIM_HERDR_UNAVAILABLE");
          const terminals = [...this.terminals.values()].map(toHerdrSnapshot);
          this.shadow.recordFetchedHerdrSnapshot(terminals);
          return Promise.resolve({ seq: this.herdrSeq, terminals });
        },
        fetchGitHubSnapshot: async () => {
          if (this.faults.failGitHubSnapshot) throw new Error("SIM_GITHUB_UNAVAILABLE");
          const items = [...this.githubItems.values()];
          this.shadow.recordFetchedGitHubSnapshot(items);
          return Promise.resolve(items);
        },
      },
      subscribeLiveSources: () => {
        const wrappedHandlers = {
          onEvent: async (event: HubEventInput): Promise<void> => { await this.hub.handleEvent(event); },
          onHerdrSignal: (signal: HubHerdrLiveSignal): Promise<void> => this.hub.handleHerdrSignal(signal),
        };
        this.liveHandlers = wrappedHandlers;
        return () => { if (this.liveHandlers === wrappedHandlers) this.liveHandlers = null; };
      },
    });
    return wrapHubWithShadow({ inner, shadow: this.shadow, limits: SIM_LIMITS, nowMs: () => this.clock.nowMsValue() });
  }

  killAndRecreateHub(): void {
    this.crashController.disarm();
    this.clock.clearAll();
    this.liveHandlers = null;
    void this.hub.stop().catch((err: unknown) => {
      if (!(err instanceof SimulatedProcessKillError)) throw err;
    });
    this.deadDbs.push(this.db);
    this.db = cloneDbAcrossCrash(this.db, true);
    const wrapped = this.createBundleWithHooks(this.db);
    this.repo = wrapped.hubStore;
    this.stateWriter = wrapped.stateWriter;
    this.hub = this.buildHub();
  }

  async runWithKillRecovery(work: () => Promise<void>): Promise<void> {
    try {
      await work();
      const bgKill = this.crashController.consumeKillError();
      if (bgKill !== null) throw bgKill;
    } catch (err: unknown) {
      if (err instanceof SimulatedProcessKillError) {
        this.crashController.consumeKillError();
        this.killAndRecreateHub();
        this.faults.failHerdrSnapshot = false;
        this.faults.deliverWireThenCrashBeforeConfirm = false;
        await this.hub.start();
        return;
      }
      throw err;
    }
  }

  async advanceClockAndRunTimers(deltaMs: number): Promise<void> {
    const due = this.clock.advanceBy(deltaMs);
    for (const timer of due) {
      if (timer.cancelled) continue;
      timer.callback();
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    }
    await this.hub.drain();
  }

  emitLiveSignal(partial: Omit<HubHerdrLiveSignal, "seq">): Promise<void> {
    this.herdrSeq += 1;
    const signal: HubHerdrLiveSignal = { ...partial, seq: this.herdrSeq };
    return this.liveHandlers !== null ? this.liveHandlers.onHerdrSignal(signal) : this.hub.handleHerdrSignal(signal);
  }

  assertAllInvariants(): void {
    assertStepInvariants({
      repo: this.repo, rules: this.rules, activeTimerCount: this.clock.activeTimers().length,
      factProbeCalls: this.factProbeCalls, readLockKeys: this.readLockKeys,
      wakeAudit: this.wakeAudit, shadow: this.shadow, violations: this.violations,
    });
  }

  assertFinalLiveness(): void {
    assertFinalLivenessInvariants({
      repo: this.repo, rules: this.rules, terminals: this.terminals, readLockKeys: this.readLockKeys,
      wakeAudit: this.wakeAudit, shadow: this.shadow, expectedEvents: this.expectedEvents,
      nowMs: this.clock.nowMsValue(), violations: this.violations,
    });
  }

  close(): void {
    this.crashController.disarm(); this.clock.clearAll(); this.db.close();
    for (const dead of this.deadDbs) dead.close(); this.deadDbs.length = 0;
  }
}
