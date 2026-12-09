import type { AgentId } from "@orca-board/contract";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import { SIM_LIMITS } from "../hub-sim-driver.ts";
import {
  SIM_IDS, SimClock, createSilentSimLogger, makeTerminalState, seedSimHubEntities,
  toFactSnapshot, toHerdrSnapshot, type FakeTerminalState,
} from "../hub-sim-env.ts";
import {
  buildRoleSlotKey, createHubService,
  type HubArmAlarmInput, type HubExecutorActionProvider, type HubRoleRuntimePort,
  type HubService, type HubTimerHandle,
} from "../index.ts";

const T0_ISO = "2026-12-09T00:00:00.000Z";
const T0 = Date.parse(T0_ISO);
const WG1_WORKER_SLOT = buildRoleSlotKey({
  projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, role: "worker",
});

/** SimClock that also records the highest number of simultaneously armed timer handles ever seen. */
class PeakTrackingClock extends SimClock {
  peakActiveTimers = 0;

  override scheduleOnce(delayMs: number, callback: () => void): HubTimerHandle {
    const handle = super.scheduleOnce(delayMs, callback);
    this.peakActiveTimers = Math.max(this.peakActiveTimers, this.activeTimers().length);
    return handle;
  }
}

interface ProviderCall {
  readonly atMs: number;
  readonly reconciling: boolean;
}

/** External action provider double: one pending action due at `dueMs` (null = nothing pending). */
class FakeActionProvider implements HubExecutorActionProvider {
  dueMs: number | null;
  readonly calls: ProviderCall[] = [];
  private readonly clock: SimClock;
  private readonly isReconciling: () => boolean;

  constructor(clock: SimClock, isReconciling: () => boolean, dueMs: number | null) {
    this.clock = clock;
    this.isReconciling = isReconciling;
    this.dueMs = dueMs;
  }

  getEarliestDueIso(): string | null {
    return this.dueMs === null ? null : new Date(this.dueMs).toISOString();
  }

  runDueActions(): Promise<void> {
    const nowMs = this.clock.nowMsValue();
    this.calls.push({ atMs: nowMs, reconciling: this.isReconciling() });
    if (this.dueMs !== null && this.dueMs <= nowMs) this.dueMs = null;
    return Promise.resolve();
  }
}

interface HubHarness {
  readonly hub: HubService;
  readonly clock: PeakTrackingClock;
  readonly p1: FakeActionProvider;
  readonly p2: FakeActionProvider;
  readonly holdNextHerdrSnapshot: () => () => void;
  readonly close: () => Promise<void>;
}

function createRuntime(terminals: ReadonlyMap<AgentId, FakeTerminalState>): HubRoleRuntimePort {
  return {
    dispatchWake: () => Promise.resolve({ delivered: true }),
    confirmWakeRead: () => Promise.resolve(true),
    stopRoleForBreaker: () => Promise.resolve(),
    getAgentRuntimeSnapshot: (agentId) => {
      const term = terminals.get(agentId);
      if (term === undefined) return null;
      return {
        agentId: term.agentId, terminalId: term.terminalId, status: term.status,
        busy: term.busy, turn: term.turn, statusChangedAtMs: term.statusChangedAtMs,
      };
    },
  };
}

function createHarness(p1DueMs: number | null, p2DueMs: number | null): HubHarness {
  const clock = new PeakTrackingClock(T0_ISO);
  const bundle = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "" });
  const terminals = new Map<AgentId, FakeTerminalState>();
  for (const id of [SIM_IDS.worker1, SIM_IDS.worker2, SIM_IDS.verifier1, SIM_IDS.auditor1, SIM_IDS.diagnostician1, SIM_IDS.planner1, SIM_IDS.liaison1]) {
    terminals.set(id, makeTerminalState(id, clock.nowMsValue()));
  }
  const ref: { hub: HubService | null; gate: Promise<void> | null; release: (() => void) | null } = { hub: null, gate: null, release: null };
  const isReconciling = (): boolean => ref.hub?.isReconciling() === true;
  const p1 = new FakeActionProvider(clock, isReconciling, p1DueMs);
  const p2 = new FakeActionProvider(clock, isReconciling, p2DueMs);
  const hub = createHubService({
    hubStore: bundle.store.hub, stateWriter: bundle.stateWriter, runtime: createRuntime(terminals),
    factProbe: { probeAgentFacts: (params) => Promise.resolve(toFactSnapshot(terminals.get(params.agentId))) },
    externalSnapshot: {
      fetchHerdrSnapshot: async () => {
        const gate = ref.gate;
        ref.gate = null;
        if (gate !== null) await gate;
        return { seq: 10, terminals: [...terminals.values()].map(toHerdrSnapshot) };
      },
      fetchGitHubSnapshot: () => Promise.resolve([]),
    },
    limits: SIM_LIMITS, logger: createSilentSimLogger(), now: () => clock.now(), scheduler: clock,
    actionProviders: [p1, p2],
  });
  ref.hub = hub;
  seedSimHubEntities(hub, terminals);
  const releaseGate = (): void => { ref.release?.(); ref.release = null; };
  return {
    hub, clock, p1, p2,
    holdNextHerdrSnapshot: () => {
      ref.gate = new Promise<void>((resolve) => { ref.release = resolve; });
      return releaseGate;
    },
    close: async () => {
      releaseGate();
      await hub.stop();
      clock.clearAll();
      bundle.store.close();
    },
  };
}

function flushMacrotask(): Promise<void> {
  return new Promise<void>((resolve) => { setImmediate(resolve); });
}

async function settle(): Promise<void> {
  for (let i = 0; i < 3; i += 1) await flushMacrotask();
}

/** Advances the simulated clock, runs every timer that came due, lets the async work settle; returns how many fired. */
async function advanceAndFireTimers(clock: SimClock, deltaMs: number): Promise<number> {
  const due = clock.advanceBy(deltaMs);
  for (const timer of due) {
    if (!timer.cancelled) timer.callback();
  }
  await settle();
  return due.length;
}

/** Exactly one armed timer handle in the whole process (SimClock + any real/faked setTimeout/setInterval), due at `dueMs`. */
function expectSingleTimerDueAt(clock: PeakTrackingClock, dueMs: number): void {
  expect(clock.activeTimers().map((t) => new Date(t.dueMs).toISOString())).toEqual([new Date(dueMs).toISOString()]);
  expect(vi.getTimerCount()).toBe(0);
  expect(clock.peakActiveTimers).toBeLessThanOrEqual(1);
}

function alarmInput(alarmKey: string, durationMs: number): HubArmAlarmInput {
  return {
    alarmKey, projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101,
    roleSlotKey: WG1_WORKER_SLOT, durationMs,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});

afterEach(() => {
  vi.useRealTimers();
});

it("#241 1② with 2 external HubExecutorActionProviders the process keeps <= 1 timer, due at min(hubAlarmDue, provider1Due, provider2Due)", async () => {
  const env = createHarness(T0 + 30_000, T0 + 20_000);
  try {
    await env.hub.start();
    await settle();
    expectSingleTimerDueAt(env.clock, T0 + 20_000);

    env.hub.armTaskAlarm(alarmInput("alarm:241:early", 10_000));
    expectSingleTimerDueAt(env.clock, T0 + 10_000);
    env.hub.cancelTaskAlarm("alarm:241:early");
    expectSingleTimerDueAt(env.clock, T0 + 20_000);

    env.hub.armTaskAlarm(alarmInput("alarm:241:late", 40_000));
    expectSingleTimerDueAt(env.clock, T0 + 20_000);
    env.p2.dueMs = null;
    await env.hub.drain();
    expectSingleTimerDueAt(env.clock, T0 + 30_000);

    expect(await advanceAndFireTimers(env.clock, 30_000 - 1)).toBe(0);
    expect(env.p1.calls.filter((c) => c.atMs >= T0 + 30_000)).toEqual([]);
    expect(await advanceAndFireTimers(env.clock, 1)).toBe(1);
    expect(env.p1.calls.filter((c) => c.atMs === T0 + 30_000).length).toBeGreaterThan(0);
    expectSingleTimerDueAt(env.clock, T0 + 40_000);
  } finally {
    await env.close();
  }
});

let pokeSeq = 0;

/** Pokes every public path that could run executor actions while a reconcile round is still in flight. */
async function pokeHubWhileReconciling(env: HubHarness): Promise<void> {
  pokeSeq += 1;
  expect(env.hub.isReconciling()).toBe(true);
  await advanceAndFireTimers(env.clock, 5_000);
  await env.hub.drain();
  await env.hub.handleEvent({
    eventId: `ev:241-poke-${String(pokeSeq)}`, triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
    workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: `501:sha-241-${String(pokeSeq)}`,
  });
  env.hub.armTaskAlarm(alarmInput(`alarm:241:poke-${String(pokeSeq)}`, 1_000));
  await advanceAndFireTimers(env.clock, 5_000);
  expect(env.clock.activeTimers().length).toBeLessThanOrEqual(1);
  expect(env.hub.isReconciling()).toBe(true);
}

function totalCalls(env: HubHarness): number {
  return env.p1.calls.length + env.p2.calls.length;
}

it("#241 1② runDueActions of the 2 external providers is called 0 times while reconciling === true", async () => {
  const env = createHarness(T0, T0 + 1_000);
  try {
    const releaseStart = env.holdNextHerdrSnapshot();
    const started = env.hub.start();
    await settle();
    await pokeHubWhileReconciling(env);
    expect(totalCalls(env)).toBe(0);
    releaseStart();
    await started;
    await advanceAndFireTimers(env.clock, 0);
    expect(env.hub.isReconciling()).toBe(false);
    expect(env.p1.calls.length).toBeGreaterThan(0);
    expect(env.p2.calls.length).toBeGreaterThan(0);

    env.p1.dueMs = env.clock.nowMsValue() + 1_000;
    env.p2.dueMs = env.clock.nowMsValue() + 2_000;
    await env.hub.drain();
    const callsBeforeReconnect = totalCalls(env);
    const releaseReconnect = env.holdNextHerdrSnapshot();
    const reconnected = env.hub.reconcileAfterReconnect();
    await settle();
    await pokeHubWhileReconciling(env);
    expect(totalCalls(env)).toBe(callsBeforeReconnect);
    releaseReconnect();
    await reconnected;
    await advanceAndFireTimers(env.clock, 0);
    expect(totalCalls(env)).toBeGreaterThan(callsBeforeReconnect);

    expect([...env.p1.calls, ...env.p2.calls].filter((c) => c.reconciling)).toEqual([]);
    expect(env.clock.peakActiveTimers).toBeLessThanOrEqual(1);
  } finally {
    await env.close();
  }
});
