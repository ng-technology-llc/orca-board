import { expect, it } from "vitest";
import { HubSimWorld, SIM_SLOTS } from "./hub-sim-driver.ts";
import { SIM_IDS } from "./hub-sim-env.ts";

it("Repro R9-#1a: sent wake with 2 confirm glitches followed by old terminal death must reset retries on staleTarget/lost, respawn, and deliver inbox", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    world.failConfirmWakeRead = true;
    await world.hub.handleEvent({
      eventId: "ev:r9-1a", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r9-1a",
    });
    // 2 confirm retries -> actionRetryCount becomes 2 while wake is in 'sent'
    await world.advanceClockAndRunTimers(600);
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.actionRetryCount).toBe(2);

    // Old terminal dies without ever reading the wake; remote confirm recovers
    if (w1 !== undefined) {
      w1.readWakeIds.clear();
      w1.alive = false;
      w1.busy = false;
      w1.status = "idle";
    }
    world.readLockKeys.clear();
    world.failConfirmWakeRead = false;
    await world.emitLiveSignal({
      kind: "finished", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null,
    });
    await world.advanceClockAndRunTimers(65_000);
    await world.hub.reconcileAfterReconnect();
    await world.advanceClockAndRunTimers(65_000);

    expect(world.respawnCalls).toBeGreaterThanOrEqual(1);
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.confirmedState).toBe("running");
    expect(world.repo.listPendingInboxForSlot(SIM_SLOTS.wg1Worker).length).toBe(0);
    expect(world.repo.listDispatchingInbox().length).toBe(0);
    world.assertFinalLiveness();
  } finally {
    world.close();
  }
});

it("Repro R9-#1b: role in wake cooldown retry (actionRetryCount>=3) that dies must reset retries on entering lost and respawn immediately", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    world.faults.deferDispatchWake = true;
    await world.hub.handleEvent({
      eventId: "ev:r9-1b", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r9-1b",
    });
    for (const ms of [1_000, 2_000]) await world.advanceClockAndRunTimers(ms);
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.actionRetryCount).toBeGreaterThanOrEqual(3);

    // Terminal dies and wake fault clears (NO reconnect!) -> entering 'lost' must give respawn a fresh 0/3 budget
    world.faults.deferDispatchWake = false;
    if (w1 !== undefined) { w1.alive = false; w1.busy = false; }
    await world.emitLiveSignal({
      kind: "removed", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null,
    });
    await world.advanceClockAndRunTimers(2_000);

    expect(world.respawnCalls).toBeGreaterThanOrEqual(1);
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.confirmedState).toBe("running");
    expect(world.repo.listPendingInboxForSlot(SIM_SLOTS.wg1Worker).length).toBe(0);
    world.assertFinalLiveness();
  } finally {
    world.close();
  }
});

it("Repro R9-#2a: role with actionRetryCount>=3 from wake retries that trips bypass_turn_limit must reset retries and execute stopRoleForBreaker", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    world.faults.deferDispatchWake = true;
    await world.hub.handleEvent({
      eventId: "ev:r9-2a", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r9-2a",
    });
    for (const ms of [1_000, 2_000]) await world.advanceClockAndRunTimers(ms);
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.actionRetryCount).toBeGreaterThanOrEqual(3);

    // Runaway terminal executes 2 bypass turns -> trips bypass_turn_limit (desiredState='stopped')
    for (const turn of [1, 2]) {
      if (w1 !== undefined) w1.turn = turn;
      await world.emitLiveSignal({
        kind: "turn", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null, turn,
      });
    }
    await world.advanceClockAndRunTimers(65_000);

    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.trippedReason).toBe("bypass_turn_limit");
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.desiredState).toBe("stopped");
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.confirmedState).toBe("stopped");
    expect(world.stopCalls).toContain(SIM_IDS.worker1);
    expect(w1?.alive).toBe(false);
    world.assertFinalLiveness();
  } finally {
    world.close();
  }
});

it("Repro R9-#2b: role with actionRetryCount>=3 from wake retries whose work group disbands must reset retries and stop terminal", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    world.faults.deferDispatchWake = true;
    await world.hub.handleEvent({
      eventId: "ev:r9-2b", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r9-2b",
    });
    for (const ms of [1_000, 2_000]) await world.advanceClockAndRunTimers(ms);
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.actionRetryCount).toBeGreaterThanOrEqual(3);

    await world.hub.disbandWorkGroup(SIM_IDS.wg1);
    await world.advanceClockAndRunTimers(5_000);

    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.desiredState).toBe("stopped");
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.confirmedState).toBe("stopped");
    expect(world.stopCalls).toContain(SIM_IDS.worker1);
    world.assertFinalLiveness();
  } finally {
    world.close();
  }
});

it("Repro R9-#3a: live watermark recovering a lost role with exhausted respawn retries must reset actionRetryCount and deliver pending inbox", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const role = world.hub.getRole(SIM_SLOTS.wg1Worker);
    expect(role).not.toBeNull();
    if (role !== null) {
      // Simulate role stuck in confirmedState='lost' with exhausted respawn_role retries (actionRetryCount=3, nextActionRetryAt=null)
      world.repo.upsertRole({
        ...role, confirmedState: "lost", actionRetryCount: 3, nextActionRetryAt: null,
        updatedAt: world.clock.now().toISOString(),
      });
    }
    await world.hub.handleEvent({
      eventId: "ev:r9-3a", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r9-3a",
    });
    // Terminal comes back alive via live herdr signal (no reconnect)
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.alive = true; w1.status = "idle"; w1.busy = false; }
    await world.emitLiveSignal({
      kind: "status", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null,
      status: "idle", busy: false,
    });

    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.confirmedState).toBe("running");
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.actionRetryCount).toBe(0);
    expect(world.wakeAudit.filter((w) => w.roleSlotKey === SIM_SLOTS.wg1Worker).length).toBe(1);
    expect(world.repo.listPendingInboxForSlot(SIM_SLOTS.wg1Worker).length).toBe(0);
    world.assertFinalLiveness();
  } finally {
    world.close();
  }
});

it("Repro R9-#3b: staying in the SAME phase (duplicate lost signal or duplicate disband while stop retrying) must NOT wipe in-progress retry count", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const role = world.hub.getRole(SIM_SLOTS.wg1Worker);
    expect(role).not.toBeNull();
    if (role !== null) {
      // Already in (desired=running, confirmed=lost) with 2 respawn failures recorded
      world.repo.upsertRole({
        ...role, confirmedState: "lost", actionRetryCount: 2,
        nextActionRetryAt: new Date(world.clock.nowMsValue() + 60_000).toISOString(),
        updatedAt: world.clock.now().toISOString(),
      });
    }
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.alive = false; w1.busy = false; }
    await world.emitLiveSignal({
      kind: "finished", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null,
    });
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.actionRetryCount).toBe(2);

    // Now test staying in (desired=stopped, confirmed=running) while stop_role has failed twice
    world.faults.failStopRole = true;
    const w2Role = world.hub.getRole(SIM_SLOTS.wg2Worker);
    expect(w2Role).not.toBeNull();
    if (w2Role !== null) {
      world.repo.upsertRole({
        ...w2Role, desiredState: "stopped", confirmedState: "running", actionRetryCount: 2,
        nextActionRetryAt: new Date(world.clock.nowMsValue() + 60_000).toISOString(),
        updatedAt: world.clock.now().toISOString(),
      });
    }
    await world.hub.disbandWorkGroup(SIM_IDS.wg2);
    expect(world.hub.getRole(SIM_SLOTS.wg2Worker)?.actionRetryCount).toBe(2);
  } finally {
    world.close();
  }
});

it("Repro R9-#3c: disbanding a work group whose role is already confirmedState='lost' must settle confirmedState to 'stopped' and clear retries", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const role = world.hub.getRole(SIM_SLOTS.wg1Worker);
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.alive = false; w1.busy = false; }
    if (role !== null) {
      world.repo.upsertRole({
        ...role, confirmedState: "lost", actionRetryCount: 3,
        nextActionRetryAt: new Date(world.clock.nowMsValue() + 10_000).toISOString(),
        updatedAt: world.clock.now().toISOString(),
      });
    }
    await world.hub.disbandWorkGroup(SIM_IDS.wg1);
    const updated = world.hub.getRole(SIM_SLOTS.wg1Worker);
    expect(updated?.desiredState).toBe("stopped");
    expect(updated?.confirmedState).toBe("stopped");
    expect(updated?.actionRetryCount).toBe(0);
    expect(updated?.nextActionRetryAt).toBeNull();
    world.assertFinalLiveness();
  } finally {
    world.close();
  }
});
