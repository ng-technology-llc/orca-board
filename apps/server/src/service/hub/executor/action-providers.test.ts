import { expect, it } from "vitest";
import { createSilentSimLogger } from "../hub-sim-env.ts";
import { SimulatedProcessKillError } from "../hub-sim-crash-store.ts";
import {
  runDueActionProviders,
  selectEarliestDueIso,
  type HubExecutorActionProvider,
} from "./action-providers.ts";

const T0 = "2026-12-09T00:00:00.000Z";
const T1 = "2026-12-09T00:00:10.000Z";
const T2 = "2026-12-09T00:00:20.000Z";
const T3 = "2026-12-09T00:00:30.000Z";

function stubProvider(
  dueIso: string | null,
  run: () => Promise<void> = () => Promise.resolve(),
): HubExecutorActionProvider {
  return {
    getEarliestDueIso: () => dueIso,
    runDueActions: run,
  };
}

it("selectEarliestDueIso picks the minimum valid ISO across hub and providers", () => {
  expect(selectEarliestDueIso(null, [])).toBeNull();
  expect(selectEarliestDueIso(T2, [])).toBe(T2);
  expect(selectEarliestDueIso(null, [stubProvider(T3), stubProvider(T1)])).toBe(T1);
  expect(selectEarliestDueIso(T2, [stubProvider(T3), stubProvider(null)])).toBe(T2);
  expect(selectEarliestDueIso(T2, [stubProvider("not-a-date"), stubProvider(T1)])).toBe(T1);
  expect(selectEarliestDueIso("not-a-date", [stubProvider(null)])).toBeNull();
});

it("runDueActionProviders skips when stopped, gate closed, not yet due, or already in flight", async () => {
  const ran: string[] = [];
  const pDue = stubProvider(T1, () => {
    ran.push("due");
    return Promise.resolve();
  });
  const pFuture = stubProvider(T3, () => {
    ran.push("future");
    return Promise.resolve();
  });
  const inFlight = new Set<HubExecutorActionProvider>();
  const trackTask = <T>(p: Promise<T>): Promise<T> => p;

  await runDueActionProviders({
    providers: [pDue, pFuture], inFlight, nowMs: Date.parse(T2),
    isStopped: () => true, isGateOpen: () => true, trackTask, logger: createSilentSimLogger(),
  });
  await runDueActionProviders({
    providers: [pDue, pFuture], inFlight, nowMs: Date.parse(T2),
    isStopped: () => false, isGateOpen: () => false, trackTask, logger: createSilentSimLogger(),
  });
  inFlight.add(pDue);
  await runDueActionProviders({
    providers: [pDue, pFuture], inFlight, nowMs: Date.parse(T2),
    isStopped: () => false, isGateOpen: () => true, trackTask, logger: createSilentSimLogger(),
  });
  expect(ran).toEqual([]);

  inFlight.delete(pDue);
  await runDueActionProviders({
    providers: [pDue, pFuture], inFlight, nowMs: Date.parse(T2),
    isStopped: () => false, isGateOpen: () => true, trackTask, logger: createSilentSimLogger(),
  });
  expect(ran).toEqual(["due"]);
  expect(inFlight.size).toBe(0);
});

it("runDueActionProviders logs normal provider errors without blocking siblings and tracks in-flight tasks", async () => {
  const ran: string[] = [];
  const loggedErrors: string[] = [];
  const gate: { release: (() => void) | null } = { release: null };
  const pendingGate = new Promise<void>((resolve) => { gate.release = resolve; });
  const trackedTasks = new Set<Promise<unknown>>();

  const pFail = stubProvider(T0, () => Promise.reject(new Error("transient_io")));
  const pSlow = stubProvider(T1, async () => {
    await pendingGate;
    ran.push("slow");
  });

  const baseLogger = createSilentSimLogger();
  const runPromise = runDueActionProviders({
    providers: [pFail, pSlow],
    inFlight: new Set(),
    nowMs: Date.parse(T2),
    isStopped: () => false,
    isGateOpen: () => true,
    trackTask: <T>(p: Promise<T>): Promise<T> => {
      trackedTasks.add(p);
      return p.finally(() => { trackedTasks.delete(p); });
    },
    logger: {
      ...baseLogger,
      error: (msg) => { loggedErrors.push(msg); },
    },
  });

  expect(trackedTasks.size).toBeGreaterThan(0);
  gate.release?.();
  await runPromise;

  expect(trackedTasks.size).toBe(0);
  expect(ran).toEqual(["slow"]);
  expect(loggedErrors).toEqual(["hub_executor_action_provider_failed"]);
});

it("runDueActionProviders rethrows SimulatedProcessKillError instead of swallowing it", async () => {
  const pOk = stubProvider(T0, () => Promise.resolve());
  const pKill = stubProvider(T0, () => Promise.reject(new SimulatedProcessKillError(1, "provider_write")));
  const inFlight = new Set<HubExecutorActionProvider>();

  await expect(
    runDueActionProviders({
      providers: [pOk, pKill],
      inFlight,
      nowMs: Date.parse(T1),
      isStopped: () => false,
      isGateOpen: () => true,
      trackTask: <T>(p: Promise<T>): Promise<T> => p,
      logger: createSilentSimLogger(),
    }),
  ).rejects.toThrow(SimulatedProcessKillError);
  expect(inFlight.size).toBe(0);
});
