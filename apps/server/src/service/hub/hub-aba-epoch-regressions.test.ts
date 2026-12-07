import { expect, it } from "vitest";
import { verifyFinalLiveness } from "./hub-sim-commands.ts";
import { HubSimWorld, SIM_SLOTS } from "./hub-sim-driver.ts";
import { SIM_IDS } from "./hub-sim-env.ts";

it("ABA epoch regression (halted path): executing -> halted -> awaiting_audit -> executing must drop old ci_failed by epoch mismatch", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "waiting"; w1.busy = false; }

    await world.hub.handleEvent({
      eventId: "ev:aba-halt-ci", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:aba-halt-ci",
    });
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.stateEpoch).toBe(1);

    // Trip worker1 breaker -> wg1 freezes as halted WITHOUT bumping stateEpoch
    await world.emitLiveSignal({
      kind: "turn", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null, turn: 3,
    });
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("halted");
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.stateEpoch).toBe(1);

    // Queue executing -> awaiting_audit -> executing while halted
    await world.hub.handleEvent({
      eventId: "ev:aba-halt-merge", triggerEvent: "pr_merged", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:aba-halt-merge",
    });
    await world.hub.handleEvent({
      eventId: "ev:aba-halt-rework", triggerEvent: "audit_failed_code", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:aba-halt-rework",
    });

    // Reset breaker: restores executing@1 (no epoch bump), then drains pr_merged (@2) and audit_failed_code (@3)
    await world.hub.resetRoleBreaker({ roleSlotKey: SIM_SLOTS.wg1Worker });
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("executing");
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.stateEpoch).toBe(3);

    const workerWakes = world.wakeAudit.filter((w) => w.role === "worker");
    expect(workerWakes.length).toBe(1);
    expect(workerWakes[0]?.ruleIds).toEqual(["wr:audit-code-rework"]);
    const droppedCi = world.repo.listInboxByStatus("dropped").find((m) => m.ruleId === "wr:ci-failed-worker");
    expect(droppedCi?.dropReason).toBe("entity_state_epoch_mismatch");
    expect(droppedCi?.entityStateEpoch).toBe(1);
    await verifyFinalLiveness(world);
  } finally {
    world.close();
  }
});

it("ABA epoch regression (reconcile backlog path): executing -> awaiting_audit -> executing queued during reconcile must drop old ci_failed", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "waiting"; w1.busy = false; }

    await world.hub.handleEvent({
      eventId: "ev:aba-rec-ci", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:aba-rec-ci",
    });
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.stateEpoch).toBe(1);

    // Enter reconciling state
    world.faults.failHerdrSnapshot = true;
    await expect(world.hub.reconcileAfterReconnect()).rejects.toThrow("SIM_HERDR_UNAVAILABLE");
    expect(world.hub.isReconciling()).toBe(true);

    // Queue pr_merged and audit_failed_code while reconciling
    await world.hub.handleEvent({
      eventId: "ev:aba-rec-merge", triggerEvent: "pr_merged", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:aba-rec-merge",
    });
    await world.hub.handleEvent({
      eventId: "ev:aba-rec-rework", triggerEvent: "audit_failed_code", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:aba-rec-rework",
    });
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("executing");
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.stateEpoch).toBe(1);

    // Reconcile completes with worker1 idle -> backlog processes (@2, @3), old ci_failed@1 drops, new audit rework@3 wakes worker1
    world.faults.failHerdrSnapshot = false;
    if (w1 !== undefined) { w1.status = "idle"; w1.busy = false; }
    await world.hub.reconcileAfterReconnect();

    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("executing");
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.stateEpoch).toBe(3);
    const workerWakes = world.wakeAudit.filter((w) => w.role === "worker");
    expect(workerWakes.length).toBe(1);
    expect(workerWakes[0]?.ruleIds).toEqual(["wr:audit-code-rework"]);
    const droppedCi = world.repo.listInboxByStatus("dropped").find((m) => m.ruleId === "wr:ci-failed-worker");
    expect(droppedCi?.dropReason).toBe("entity_state_epoch_mismatch");
    expect(droppedCi?.entityStateEpoch).toBe(1);
    await verifyFinalLiveness(world);
  } finally {
    world.close();
  }
});

it("ABA epoch regression (in-flight rollback path): unconfirmed sent ci_failed@1 rolled back after executing -> awaiting_audit -> executing must drop", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    world.failConfirmWakeRead = true;

    await world.hub.handleEvent({
      eventId: "ev:aba-rb-ci", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:aba-rb-ci",
    });
    expect(world.repo.listDispatchingInbox().length).toBe(1);

    // Simulate wire wake lost before terminal persisted wakeId; terminal remains idle
    if (w1 !== undefined) { w1.readWakeIds.clear(); w1.status = "idle"; w1.busy = false; }
    world.readLockKeys.clear();
    const wakesBeforeRollback = world.wakeAudit.filter((w) => w.role === "worker").length;

    // Cycle wg1 through executing@1 -> awaiting_audit@2 -> executing@3 while ci_failed@1 is still in-flight (sent)
    await world.hub.handleEvent({
      eventId: "ev:aba-rb-merge", triggerEvent: "pr_merged", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:aba-rb-merge",
    });
    await world.hub.handleEvent({
      eventId: "ev:aba-rb-rework", triggerEvent: "audit_failed_code", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:aba-rb-rework",
    });
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("executing");
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.stateEpoch).toBe(3);

    // Clear confirm glitch and step through confirm retry backoff -> rollback -> ci_failed@1 dropped, audit_rework@3 delivered!
    world.failConfirmWakeRead = false;
    await world.advanceClockAndRunTimers(1_000);
    await world.advanceClockAndRunTimers(2_000);
    await world.advanceClockAndRunTimers(5_000);

    const wakesAfterRollback = world.wakeAudit.filter((w) => w.role === "worker").slice(wakesBeforeRollback);
    expect(wakesAfterRollback.length).toBe(1);
    expect(wakesAfterRollback[0]?.ruleIds).toEqual(["wr:audit-code-rework"]);
    const droppedCi = world.repo.listInboxByStatus("dropped").find((m) => m.ruleId === "wr:ci-failed-worker");
    expect(droppedCi?.dropReason).toBe("entity_state_epoch_mismatch");
    expect(droppedCi?.entityStateEpoch).toBe(1);
    await verifyFinalLiveness(world);
  } finally {
    world.close();
  }
});
