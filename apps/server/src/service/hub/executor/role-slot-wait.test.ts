import { expect, it } from "vitest";
import { createSqliteStore } from "../../../adapters/sqlite-store.ts";
import type { HubStoragePort } from "../../../adapters/sqlite-hub-types.ts";
import { rotateRoleSlotGenerationInTx } from "../hub-role-state.ts";
import { SIM_IDS, createSilentSimLogger } from "../hub-sim-env.ts";
import { buildRoleSlotKey } from "../hub-wake-rules.ts";
import { runDueRetiringStops } from "./role-slot-retiring.ts";
import { recordRoleSlotWaitingInTx } from "./role-slot-wait.ts";

const T0 = "2026-12-09T00:00:00.000Z";
const T_WARN = "2026-12-09T00:10:00.000Z";
const T_LATER = "2026-12-09T00:15:00.000Z";

function openMemoryHubStore(): { readonly hubStore: HubStoragePort; readonly close: () => void } {
  const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "/unused" });
  return { hubStore: store.hub, close: () => { store.close(); } };
}

function seedSlot(hubStore: HubStoragePort, issueNumber: number): string {
  const roleSlotKey = buildRoleSlotKey({
    projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber, role: "verifier",
  });
  hubStore.upsertRole({
    roleSlotKey, projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber, role: "verifier",
    agentId: null, terminalId: null, desiredState: "running", confirmedState: "stopped",
    startedAt: T0, timeoutAt: "2026-12-09T06:00:00.000Z", wakeCount: 0, maxWakeCount: 6,
    bypassTurnCount: 0, maxBypassTurnCount: 2, lastObservedTurn: 0, expectedHubTurns: 0,
    activeHubTurn: false, trippedReason: null, trippedAt: null, actionRetryCount: 0,
    nextActionRetryAt: null, updatedAt: T0,
  });
  return roleSlotKey;
}

function recordWaitAt(hubStore: HubStoragePort, slotKey: string, iso: string): void {
  const role = hubStore.getRole(slotKey);
  if (role === null) throw new Error("missing_role");
  recordRoleSlotWaitingInTx({
    hubStore, role, reason: "deferred_concurrency", warnMs: 600_000, stuckAlarmMs: 1_800_000,
    retryBaseMs: 1_000, nowDate: new Date(iso),
  });
}

it("deduplicates concurrency_wait_prolonged alerts per (workGroupId, issueNumber, role) across distinct issues", () => {
  const { hubStore, close } = openMemoryHubStore();
  try {
    const slot101 = seedSlot(hubStore, 101);
    const slot102 = seedSlot(hubStore, 102);

    for (const iso of [T0, T_WARN, T_LATER]) {
      recordWaitAt(hubStore, slot101, iso);
      recordWaitAt(hubStore, slot102, iso);
    }

    const alerts = hubStore.listHubAlerts().filter((a) => a.kind === "concurrency_wait_prolonged");
    expect(alerts.length).toBe(2);
    expect(alerts.map((a) => a.issueNumber).sort()).toEqual([101, 102]);
  } finally {
    close();
  }
});

it("completes retiring rows with null agentId immediately and clears waiting slot cooldown", async () => {
  const { hubStore, close } = openMemoryHubStore();
  try {
    const slotKey = seedSlot(hubStore, 101);
    const role = hubStore.getRole(slotKey);
    if (role === null) throw new Error("missing_role");
    hubStore.upsertRole({ ...role, nextActionRetryAt: T_LATER, updatedAt: T0 });
    hubStore.insertRetiringRoleInstance({
      roleInstanceId: "rol:0123456789abcdef", agentId: null, terminalId: null,
      roleSlotKey: slotKey, workGroupId: SIM_IDS.wg1, stopReason: "generation_replaced",
      createdAt: T0, updatedAt: T0,
    });

    await runDueRetiringStops({
      hubStore,
      runtime: {
        dispatchWake: () => Promise.resolve({ delivered: true }),
        confirmWakeRead: () => Promise.resolve(true),
        stopRoleForBreaker: () => Promise.reject(new Error("should_not_be_called")),
        getAgentRuntimeSnapshot: () => null,
      },
      logger: createSilentSimLogger(),
      inFlightRetiring: new Set(),
      retryBaseMs: 1_000,
      now: () => new Date(T_WARN),
      trackTask: <T>(p: Promise<T>): Promise<T> => p,
    });

    expect(hubStore.listPendingRetiringRoleInstances(slotKey).length).toBe(0);
    expect(hubStore.getRole(slotKey)?.nextActionRetryAt).toBeNull();
    expect(() =>
      rotateRoleSlotGenerationInTx({
        hubStore, roleSlotKey: "slot:nonexistent", spawnReason: "fresh_generation",
        stopReason: "generation_replaced", nowIso: T_WARN,
      }),
    ).toThrow(/unknown role slot/u);
  } finally {
    close();
  }
});
