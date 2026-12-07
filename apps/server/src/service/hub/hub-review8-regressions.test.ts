import { expect, it } from "vitest";
import { HubSimWorld, SIM_SLOTS } from "./hub-sim-driver.ts";
import { SIM_IDS } from "./hub-sim-env.ts";

it("Repro R8-#1a: live role confirmWakeRead=false exhaustion must emit alert and NOT permanently deadlock subsequent wakes", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    world.failConfirmWakeRead = true;
    await world.hub.handleEvent({
      eventId: "ev:r8-1a-1", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r8-1a",
    });
    // SSH recovers, but wakeId is absent from conversation file (clean false: terminal never read it!)
    if (w1 !== undefined) { w1.readWakeIds.clear(); w1.status = "idle"; w1.busy = false; }
    world.readLockKeys.clear();
    world.failConfirmWakeRead = false;
    for (let i = 0; i < 4; i += 1) {
      await world.advanceClockAndRunTimers(10_000);
    }
    // Must have emitted an action_failed alert when retries hit cap, AND rolled-back wake already auto-recovered!
    expect(world.boardAlerts.length).toBeGreaterThanOrEqual(1);
    expect(world.wakeAudit.length).toBeGreaterThanOrEqual(2);

    // Terminal finishes that turn and becomes idle; a new event arrives -> MUST deliver cleanly!
    if (w1 !== undefined) { w1.status = "idle"; w1.busy = false; }
    const wakesBefore = world.wakeAudit.length;
    await world.hub.handleEvent({
      eventId: "ev:r8-1a-2", triggerEvent: "owner_question_answered", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "q:r8-1a-next",
    });
    await world.advanceClockAndRunTimers(65_000);
    expect(world.wakeAudit.length).toBeGreaterThan(wakesBefore);
    expect(world.repo.listPendingInboxForSlot(SIM_SLOTS.wg1Worker).length).toBe(0);
    world.assertFinalLiveness();
  } finally {
    world.close();
  }
});

it("Repro R8-#1b: sent wake whose confirmWakeRead throws maxRetries times must emit alert AND self-settle when remote recovers without reconnect", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    world.failConfirmWakeRead = true;
    await world.hub.handleEvent({
      eventId: "ev:r8-1b-1", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r8-1b",
    });
    for (let i = 0; i < 4; i += 1) {
      await world.advanceClockAndRunTimers(10_000);
    }
    expect(world.boardAlerts.length).toBeGreaterThanOrEqual(1);
    expect(world.repo.listDispatchingInbox().filter((m) => m.status === "sent").length).toBe(1);

    // Remote SSH recovers WITHOUT triggering full herdr-core reconnect!
    world.failConfirmWakeRead = false;
    await world.advanceClockAndRunTimers(65_000);
    // Sent row MUST settle to delivered automatically without duplicate wake!
    expect(world.repo.listDispatchingInbox().length).toBe(0);
    expect(world.wakeAudit.length).toBe(1);
    world.assertFinalLiveness();
  } finally {
    world.close();
  }
});

it("Repro R8-#2: resetRoleBreaker after breaker stop must respawn stopped role (without test reviving fake terminal) and reset rule counters", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    // Trip rework_limit (maxTriggerCount=2 on verification_rejected -> 3rd trips and stops worker1!)
    for (const n of [1, 2, 3]) {
      const w1 = world.terminals.get(SIM_IDS.worker1);
      if (w1 !== undefined && w1.alive) { w1.status = "idle"; w1.busy = false; }
      await world.hub.handleEvent({
        eventId: `ev:r8-2-rej-${String(n)}`, triggerEvent: "verification_rejected",
        projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: `501:r8-rej-${String(n)}`,
      });
    }
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.confirmedState).toBe("stopped");

    // Enqueue a pending event while halted (must stay pending)
    await world.hub.handleEvent({
      eventId: "ev:r8-2-after", triggerEvent: "verification_rejected",
      projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:r8-rej-after",
    });
    const wakesBeforeReset = world.wakeAudit.length;

    // Owner calls resetRoleBreaker WITHOUT manually reviving w1.alive = true and WITHOUT passing resetRuleScopeKeys!
    await world.hub.resetRoleBreaker({ roleSlotKey: SIM_SLOTS.wg1Worker });
    await world.advanceClockAndRunTimers(2_000);

    // Role MUST be respawned to confirmedState='running', rule counter reset, and queued event delivered!
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.confirmedState).toBe("running");
    expect(world.wakeAudit.length).toBe(wakesBeforeReset + 1);
    expect(world.repo.listPendingInboxForSlot(SIM_SLOTS.wg1Worker).length).toBe(0);
    world.assertFinalLiveness();
  } finally {
    world.close();
  }
});

it("Repro R8-#3: new event + idle arriving while confirmWakeRead is in flight must wake immediately after confirm AND not leave stale activeHubTurn", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    let releaseConfirm!: () => void;
    let notifyConfirmEntered!: () => void;
    const confirmEntered = new Promise<void>((res) => { notifyConfirmEntered = res; });
    world.confirmWakeReadGate = () => new Promise<void>((res) => { releaseConfirm = res; notifyConfirmEntered(); });

    const ev1Promise = world.hub.handleEvent({
      eventId: "ev:r8-3-1", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r8-3-1",
    });
    await confirmEntered;

    // While confirmWakeRead for ev1 is STILL in flight:
    // 1) ev2 arrives for the same slot, AND
    // 2) worker1 finishes turn 1 and becomes idle!
    const ev2Promise = world.hub.handleEvent({
      eventId: "ev:r8-3-2", triggerEvent: "owner_question_answered", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "q:r8-3-2",
    });
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "idle"; w1.busy = false; }
    const idlePromise = world.emitLiveSignal({
      kind: "status", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null,
      status: "idle", busy: false, turn: 1,
    });

    releaseConfirm();
    await Promise.all([ev1Promise, ev2Promise, idlePromise]);

    // ev2 MUST have been dispatched automatically (NOT stuck in pending with 0 timers)!
    expect(world.wakeAudit.filter((w) => w.roleSlotKey === SIM_SLOTS.wg1Worker).length).toBe(2);
    expect(world.repo.listPendingInboxForSlot(SIM_SLOTS.wg1Worker).length).toBe(0);
    world.assertFinalLiveness();
  } finally {
    world.close();
  }
});

it("Repro R8-#4: split herdr-core (status=new_reply then turn=1 without status) must keep idle/new_reply, clear activeHubTurn, and reject bypass alarm reset", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    world.hub.armTaskAlarm({
      alarmKey: "alarm:r8-4", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, roleSlotKey: SIM_SLOTS.wg1Worker,
    });
    await world.hub.handleEvent({
      eventId: "ev:r8-4", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r8-4",
    });
    const w1 = world.terminals.get(SIM_IDS.worker1);
    // Real herdr-core order when turn completes:
    // 1) status changes to working while running
    await world.emitLiveSignal({ kind: "status", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null, status: "working", busy: true });
    // 2) status changes to new_reply (busy=false) BEFORE turn increments
    if (w1 !== undefined) { w1.status = "new_reply"; w1.busy = false; }
    await world.emitLiveSignal({ kind: "status", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null, status: "new_reply", busy: false });
    // 3) separate next seq emits kind="turn" (turn=1) WITHOUT status/busy!
    await world.emitLiveSignal({ kind: "turn", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null, turn: 1 });

    // Watermark MUST stay new_reply / busy=false (NOT overwritten to working!) and activeHubTurn MUST be false!
    const wm = world.repo.getTerminalWatermark(SIM_IDS.worker1);
    expect(wm?.status).toBe("new_reply");
    expect(wm?.busy).toBe(false);
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.activeHubTurn).toBe(false);

    const genBeforeBypass = world.repo.getAlarm("alarm:r8-4")?.generation ?? 0;
    // 10s later another AI bypasses hub -> worker enters working before turn increments -> alarm MUST NOT reset!
    world.clock.advanceBy(10_000);
    if (w1 !== undefined) { w1.status = "working"; w1.busy = true; w1.statusChangedAtMs = world.clock.nowMsValue(); }
    await world.emitLiveSignal({
      kind: "status", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null,
      status: "working", busy: true, statusChangedAtMs: world.clock.nowMsValue(),
    });
    expect(world.repo.getAlarm("alarm:r8-4")?.generation).toBe(genBeforeBypass);
  } finally {
    world.close();
  }
});
