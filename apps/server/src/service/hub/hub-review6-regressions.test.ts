import { expect, it } from "vitest";
import { HubSimWorld, SIM_LIMITS, SIM_SLOTS } from "./hub-sim-driver.ts";
import { SIM_IDS } from "./hub-sim-env.ts";

async function flushMicrotasks(count = 10): Promise<void> {
  for (let i = 0; i < count; i += 1) await Promise.resolve();
}

it("Repro #2a: in-flight dispatchWake concurrent with reconcileAfterReconnect must NOT double-wake or record false bypass turn", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    let releaseWake!: () => void;
    let notifyWakeEntered!: () => void;
    const wakeEntered = new Promise<void>((res) => { notifyWakeEntered = res; });
    world.dispatchWakeGate = () => new Promise<void>((res) => { releaseWake = res; notifyWakeEntered(); });

    const evPromise = world.hub.handleEvent({
      eventId: "ev:r6-2a", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r6-2a",
    });
    await wakeEntered;

    // Trigger reconnect WHILE dispatchWake(W1) is still paused in flight (not yet in conversation file!)
    const recPromise = world.hub.reconcileAfterReconnect();
    await flushMicrotasks(12);
    releaseWake();
    await Promise.all([evPromise, recPromise]);

    // Worker goes idle -> MUST NOT receive a 2nd duplicate wake, and bypassTurnCount MUST be 0!
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "idle"; w1.busy = false; }
    await world.emitLiveSignal({ kind: "status", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null, status: "idle", busy: false });
    expect(world.wakeAudit.filter((w) => w.targetAgentId === SIM_IDS.worker1).length).toBe(1);
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.bypassTurnCount).toBe(0);
  } finally {
    world.close();
  }
});

it("Repro #2b: transient confirmWakeRead error after wire delivery must NOT resend with a new wakeId", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const alarm = world.hub.armTaskAlarm({
      alarmKey: "alarm:r6-2b", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, roleSlotKey: SIM_SLOTS.wg1Worker,
    });
    const initialGen = alarm.generation;

    // Wire delivery succeeds, then confirmWakeRead throws SSH glitch!
    world.failConfirmWakeRead = true;
    await world.hub.handleEvent({
      eventId: "ev:r6-2b", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r6-2b",
    });
    expect(world.wakeAudit.length).toBe(1);

    // Worker becomes idle & SSH recovers -> reconcile confirms original wakeId WITHOUT dispatching a 2nd wake, AND resets alarm!
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "idle"; w1.busy = false; }
    world.failConfirmWakeRead = false;
    await world.hub.reconcileAfterReconnect();
    expect(world.wakeAudit.length).toBe(1);
    expect((world.repo.getAlarm("alarm:r6-2b")?.generation ?? 0) > initialGen).toBe(true);
  } finally {
    world.close();
  }
});

it("Repro #2c: after dispatchWake retries exhaust, reconnect must reset actionRetryCount so healthy role delivers pending inbox", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    world.faults.failDispatchWake = true;
    await world.hub.handleEvent({
      eventId: "ev:r6-2c", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r6-2c",
    });
    for (let i = 0; i < 4; i += 1) {
      await world.advanceClockAndRunTimers(10_000);
    }
    world.faults.failDispatchWake = false;
    await world.hub.reconcileAfterReconnect();
    expect(world.wakeAudit.filter((w) => w.targetAgentId === SIM_IDS.worker1).length).toBe(1);
    expect(world.repo.listPendingInboxForSlot(SIM_SLOTS.wg1Worker).length).toBe(0);
  } finally {
    world.close();
  }
});

it("Repro #3a: Segment 5 approval (waiting -> working on same authorized turn) must re-arm paused alarm and detect subsequent freeze", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    world.hub.armTaskAlarm({
      alarmKey: "alarm:r6-3a", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, roleSlotKey: SIM_SLOTS.wg1Worker,
    });
    await world.hub.handleEvent({
      eventId: "ev:r6-3a", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r6-3a",
    });
    const w1 = world.terminals.get(SIM_IDS.worker1);
    await world.emitLiveSignal({ kind: "status", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null, status: "working", busy: true });
    await world.emitLiveSignal({ kind: "turn", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null, turn: 1 });
    if (w1 !== undefined) { w1.status = "waiting"; w1.busy = false; }
    await world.emitLiveSignal({ kind: "status", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null, status: "waiting", busy: false });
    expect(world.repo.getAlarm("alarm:r6-3a")?.state).toBe("paused_waiting");

    // Owner clicks approve -> terminal returns to working (still turn=1, no owner_question_answered event!)
    world.clock.advanceBy(5_000);
    if (w1 !== undefined) { w1.status = "working"; w1.busy = true; w1.statusChangedAtMs = world.clock.nowMsValue(); w1.conversationLastWriteMs = world.clock.nowMsValue(); }
    await world.emitLiveSignal({ kind: "status", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null, status: "working", busy: true, statusChangedAtMs: world.clock.nowMsValue() });
    expect(world.repo.getAlarm("alarm:r6-3a")?.state).toBe("armed");

    await world.advanceClockAndRunTimers(SIM_LIMITS.stuckAlarmMs + 1_000);
    expect(world.wakeAudit.filter((w) => w.role === "diagnostician").length).toBeGreaterThanOrEqual(1);
  } finally {
    world.close();
  }
});

it("Repro #3b: process_gone alarm verdict MUST write managed_role_lost event and emit critical alert instead of silent deadlock", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "working"; w1.busy = true; }
    world.hub.armTaskAlarm({
      alarmKey: "alarm:r6-3b", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, roleSlotKey: SIM_SLOTS.wg1Worker,
    });
    if (w1 !== undefined) { w1.alive = false; w1.busy = false; }
    await world.advanceClockAndRunTimers(SIM_LIMITS.stuckAlarmMs + 1_000);

    const lostEvents = world.repo.listEventsByStatus("processed").filter((e) => e.triggerEvent === "managed_role_lost");
    expect(lostEvents.length).toBeGreaterThanOrEqual(1);
    expect(world.boardAlerts.length).toBeGreaterThanOrEqual(1);
  } finally {
    world.close();
  }
});

it("Repro #4a: stale sha-0 ci_failed must NOT co-fire with sha-1 ci_passed or wake mutually exclusive worker + verifier", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    await world.hub.handleEvent({
      eventId: "ev:r6-4a-0", layer: "sub_task", triggerEvent: "ci_failed",
      projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-0",
    });
    await world.hub.handleEvent({
      eventId: "ev:r6-4a-1", layer: "sub_task", triggerEvent: "ci_passed",
      projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-1",
    });
    await world.hub.handleEvent({
      eventId: "ev:r6-4a-done", layer: "sub_task", triggerEvent: "worker_completed",
      projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-1",
    });
    const rolesWoken = world.wakeAudit.map((w) => w.role);
    expect(rolesWoken).toEqual(["verifier"]);
    expect(world.hub.getSubTask(SIM_IDS.wg1, 101)?.state).toBe("awaiting_verification");
  } finally {
    world.close();
  }
});

it("Repro #4b: tripping worker breaker must halt work group so subsequent pr_merged cannot wake auditor until reset", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    await world.emitLiveSignal({
      kind: "turn", agentId: SIM_IDS.worker1,
      terminalId: world.terminals.get(SIM_IDS.worker1)?.terminalId ?? null, turn: 2,
    });
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("halted");
    await world.hub.handleEvent({
      eventId: "ev:r6-4b-merge", triggerEvent: "pr_merged", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-halted",
    });
    expect(world.wakeAudit.filter((w) => w.role === "auditor").length).toBe(0);

    await world.hub.resetRoleBreaker({ roleSlotKey: SIM_SLOTS.wg1Worker });
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("awaiting_audit");
    expect(world.wakeAudit.filter((w) => w.role === "auditor").length).toBe(1);
  } finally {
    world.close();
  }
});

it("Repro #4c: 3-layer sub_task alarm fires wr:st-stuck-diagnose and GitHub snapshot routes to sub_task layer", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "working"; w1.busy = true; }
    world.hub.armTaskAlarm({
      alarmKey: "alarm:r6-4c-st", layer: "sub_task", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, roleSlotKey: SIM_SLOTS.wg1Worker,
    });
    await world.advanceClockAndRunTimers(SIM_LIMITS.stuckAlarmMs + 1_000);
    expect(world.hub.getSubTask(SIM_IDS.wg1, 101)?.state).toBe("diagnosing");
    expect(world.wakeAudit.some((w) => w.ruleIds.includes("wr:st-stuck-diagnose"))).toBe(true);

    // GitHub snapshot for an active sub_task routes ci_passed to sub_task layer (not hardcoded work_group)
    world.repo.createSubTask({
      workGroupId: SIM_IDS.wg2, issueNumber: 102, projectId: SIM_IDS.projectId,
      state: "awaiting_ci", preHaltState: null, prNumber: 502, headSha: "bbbb222",
      haltedReason: null, updatedAt: world.clock.now().toISOString(),
    });
    const gh2 = world.githubItems.get(SIM_IDS.wg2);
    if (gh2 !== undefined) { gh2.ciStatus = "passed"; gh2.headSha = "bbbb222"; }
    await world.hub.reconcileAfterReconnect();
    expect(world.hub.getSubTask(SIM_IDS.wg2, 102)?.state).toBe("awaiting_verification");
  } finally {
    world.close();
  }
});

it("Repro #5a: remote SSH probe hung on wg1 inside drain() must NOT block wg2 sync processing or wg2 wake dispatch", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "working"; w1.busy = true; }
    world.hub.armTaskAlarm({
      alarmKey: "alarm:r6-5a", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, roleSlotKey: SIM_SLOTS.wg1Worker,
    });
    let releaseProbe!: () => void;
    let notifyProbeEntered!: () => void;
    const probeEntered = new Promise<void>((res) => { notifyProbeEntered = res; });
    world.factProbeGate = () => new Promise<void>((res) => { releaseProbe = res; notifyProbeEntered(); });

    // Advance clock without firing timer callback, then trigger drain() so wg1's SSH probe holds drain()
    world.clock.advanceBy(SIM_LIMITS.stuckAlarmMs + 1_000);
    const wg1Drain = world.hub.drain();
    await probeEntered;

    // While wg1's SSH factProbe is STILL HUNG, unrelated wg2 receives ci_failed!
    // Must resolve BEFORE releaseProbe() is ever called!
    await world.hub.handleEvent({
      eventId: "ev:r6-5a-wg2", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg2, issueNumber: 102, subjectKey: "502:sha-unblocked",
    });
    expect(world.repo.listEventsByStatus("pending").filter((e) => e.workGroupId === SIM_IDS.wg2).length).toBe(0);
    expect(world.wakeAudit.some((w) => w.workGroupId === SIM_IDS.wg2)).toBe(true);

    releaseProbe();
    await wg1Drain;
  } finally {
    world.close();
  }
});

it("Repro #5b: hub.stop() must wait for timer-triggered in-flight probe before returning", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "working"; w1.busy = true; }
    world.hub.armTaskAlarm({
      alarmKey: "alarm:r6-5b", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, roleSlotKey: SIM_SLOTS.wg1Worker,
    });
    let releaseProbe!: () => void;
    let notifyProbeEntered!: () => void;
    const probeEntered = new Promise<void>((res) => { notifyProbeEntered = res; });
    world.factProbeGate = () => new Promise<void>((res) => { releaseProbe = res; notifyProbeEntered(); });

    const due = world.clock.advanceBy(SIM_LIMITS.stuckAlarmMs + 1_000);
    for (const t of due) t.callback();
    await probeEntered;

    let stopResolved = false;
    const stopPromise = world.hub.stop().then(() => { stopResolved = true; });
    await flushMicrotasks(12);
    // stop() MUST NOT resolve while the timer-triggered factProbe is still in flight!
    expect(stopResolved).toBe(false);
    releaseProbe();
    await stopPromise;
    expect(stopResolved).toBe(true);
  } finally {
    world.close();
  }
});

it("Repro #5c: disbandWorkGroup must purge archived events and dead terminal watermarks for disbanded queue", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    await world.hub.handleEvent({
      eventId: "ev:r6-5c-1", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-5c",
    });
    await world.hub.disbandWorkGroup(SIM_IDS.wg1);
    const remainingArchived = world.repo.listEventsByStatus("archived").filter((e) => e.queueKey === `wg:${SIM_IDS.wg1}`);
    expect(remainingArchived.length).toBe(0);
    expect(world.repo.getTerminalWatermark(SIM_IDS.worker1)).toBeNull();
  } finally {
    world.close();
  }
});
