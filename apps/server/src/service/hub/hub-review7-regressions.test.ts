import { AgentIdSchema, TerminalIdSchema } from "@orca-board/contract";
import { expect, it } from "vitest";
import { HubSimWorld, SIM_SLOTS } from "./hub-sim-driver.ts";
import { SIM_IDS } from "./hub-sim-env.ts";

it("Repro R7-#2a: sent wake for crashed agent must roll back when replaced by healthy instance instead of deadlocking role slot", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "idle"; w1.busy = false; }

    // Wire send succeeds, then old worker1 crashes BEFORE flushing wakeId into conversation file!
    world.failConfirmWakeRead = false;
    await world.hub.handleEvent({
      eventId: "ev:r7-2a-1", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r7-2a",
    });
    // Simulate crashed before read: strip readWakeIds & manually test via fresh unconfirmed sent state
    const worker1b = AgentIdSchema.parse("m1:simw1b");
    const term1b = TerminalIdSchema.parse("m1:term-simw1b");
    world.terminals.set(worker1b, {
      agentId: worker1b, terminalId: term1b, status: "idle", busy: false, alive: true,
      turn: 0, statusChangedAtMs: world.clock.nowMsValue(), screenDigest: "scr:simw1b:0",
      conversationLastWriteMs: world.clock.nowMsValue(), readWakeIds: new Set<string>(),
    });

    // Trigger a 2nd wake on worker1 where wire delivers but readWakeIds is cleared before confirmWakeRead
    if (w1 !== undefined) { w1.status = "idle"; w1.busy = false; }
    world.failConfirmWakeRead = true;
    await world.hub.handleEvent({
      eventId: "ev:r7-2a-2", triggerEvent: "owner_question_answered", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "q:r7-2a-crash",
    });
    // Old worker1 dies without ever recording that wakeId in its conversation file!
    if (w1 !== undefined) { w1.alive = false; w1.busy = false; w1.readWakeIds.clear(); }
    world.failConfirmWakeRead = false;

    // Healthy replacement worker1b takes over the same role slot
    world.hub.registerRole({
      roleSlotKey: SIM_SLOTS.wg1Worker, agentId: worker1b, terminalId: term1b,
      projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, role: "worker",
    });
    await world.hub.reconcileAfterReconnect();
    await world.advanceClockAndRunTimers(5_000);

    // Follow-up message arrives for the healthy replacement
    const t1b = world.terminals.get(worker1b);
    if (t1b !== undefined) { t1b.status = "idle"; t1b.busy = false; }
    await world.hub.handleEvent({
      eventId: "ev:r7-2a-3", triggerEvent: "owner_question_answered", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "q:r7-2a-next",
    });

    const wakesToReplacement = world.wakeAudit.filter((w) => w.targetAgentId === worker1b);
    expect(wakesToReplacement.length).toBeGreaterThanOrEqual(2);
    expect(world.repo.listDispatchingInbox().filter((m) => m.roleSlotKey === SIM_SLOTS.wg1Worker).length).toBe(0);
  } finally {
    world.close();
  }
});

it("Repro R7-#2b: explicit confirmWakeRead=false exhaustion on live role must roll back sent wake and discardInboxForSlot clears stuck rows", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    world.failConfirmWakeRead = true;
    await world.hub.handleEvent({
      eventId: "ev:r7-2b-1", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r7-2b",
    });
    // Now SSH recovers, but confirmWakeRead explicitly returns false (wakeId truly absent from file!)
    if (w1 !== undefined) { w1.readWakeIds.clear(); w1.status = "idle"; w1.busy = false; }
    world.failConfirmWakeRead = false;

    for (let i = 0; i < 4; i += 1) {
      await world.advanceClockAndRunTimers(10_000);
    }
    // Sent row MUST NOT remain permanently stuck as 'sent' locking out the slot!
    const stuckSent = world.repo.listDispatchingInbox().filter((m) => m.roleSlotKey === SIM_SLOTS.wg1Worker && m.status === "sent");
    expect(stuckSent.length).toBe(0);
  } finally {
    world.close();
  }
});

it("Repro R7-#3: events arriving while work group is halted stay pending, run after reset, and stale wakes are dropped if a queued transition moves state", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    // Trip worker1 via bypass turns -> wg1 becomes 'halted'
    await world.emitLiveSignal({
      kind: "turn", agentId: SIM_IDS.worker1,
      terminalId: world.terminals.get(SIM_IDS.worker1)?.terminalId ?? null, turn: 2,
    });
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("halted");

    // Non-known-fact event arrives while halted -> stays pending, executes cleanly on reset
    await world.hub.handleEvent({
      eventId: "ev:r7-3-ans", triggerEvent: "owner_question_answered", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "q:r7-3",
    });
    expect(world.wakeAudit.length).toBe(0);
    expect(world.repo.listEventsByStatus("pending").filter((e) => e.workGroupId === SIM_IDS.wg1).length).toBe(1);

    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.alive = true; w1.status = "idle"; w1.busy = false; }
    await world.hub.resetRoleBreaker({ roleSlotKey: SIM_SLOTS.wg1Worker });
    await world.emitLiveSignal({ kind: "status", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null, status: "idle", busy: false });
    expect(world.wakeAudit.some((w) => w.role === "worker" && w.triggerEvents.includes("owner_question_answered"))).toBe(true);
    world.assertAllInvariants();

    // Trip again, then queue BOTH owner_question_answered and pr_merged while halted:
    // on reset, pr_merged advances wg1 to awaiting_audit -> auditor wakes, stale worker wake is dropped!
    await world.emitLiveSignal({
      kind: "turn", agentId: SIM_IDS.worker1,
      terminalId: world.terminals.get(SIM_IDS.worker1)?.terminalId ?? null, turn: 5,
    });
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("halted");
    await world.hub.handleEvent({
      eventId: "ev:r7-3-ans-2", triggerEvent: "owner_question_answered", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "q:r7-3-stale",
    });
    await world.hub.handleEvent({
      eventId: "ev:r7-3-merge", triggerEvent: "pr_merged", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r7-3",
    });
    expect(world.repo.listEventsByStatus("pending").filter((e) => e.workGroupId === SIM_IDS.wg1).length).toBe(2);

    const workerWakesBefore = world.wakeAudit.filter((w) => w.role === "worker").length;
    if (w1 !== undefined) { w1.alive = true; w1.status = "idle"; w1.busy = false; }
    await world.hub.resetRoleBreaker({ roleSlotKey: SIM_SLOTS.wg1Worker });
    await world.emitLiveSignal({ kind: "status", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null, status: "idle", busy: false });

    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("awaiting_audit");
    expect(world.wakeAudit.some((w) => w.role === "auditor" && w.triggerEvents.includes("pr_merged"))).toBe(true);
    expect(world.wakeAudit.filter((w) => w.role === "worker").length).toBe(workerWakesBefore);
    expect(world.repo.listInboxByStatus("dropped").some((m) => m.ruleId === "wr:owner-answer-resume")).toBe(true);
    world.assertAllInvariants();
  } finally {
    world.close();
  }
});

it("Repro R7-#4: merged (turn, idle) watermark and reconnect snapshot MUST clear activeHubTurn so bypass working cannot reset alarm", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    world.hub.armTaskAlarm({
      alarmKey: "alarm:r7-4", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, roleSlotKey: SIM_SLOTS.wg1Worker,
    });
    await world.hub.handleEvent({
      eventId: "ev:r7-4", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r7-4",
    });

    // Authorized turn finishes AND becomes idle in a SINGLE coalesced watermark update!
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "idle"; w1.busy = false; }
    await world.emitLiveSignal({
      kind: "status", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null,
      status: "idle", busy: false, turn: 1,
    });
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.activeHubTurn).toBe(false);

    const alarmBeforeBypass = world.repo.getAlarm("alarm:r7-4");
    expect(alarmBeforeBypass).not.toBeNull();
    const genBefore = alarmBeforeBypass?.generation ?? 0;

    // 10s later another AI bypasses hub -> worker enters working BEFORE turn increments -> MUST NOT reset alarm!
    world.clock.advanceBy(10_000);
    if (w1 !== undefined) { w1.status = "working"; w1.busy = true; w1.statusChangedAtMs = world.clock.nowMsValue(); }
    await world.emitLiveSignal({
      kind: "status", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null,
      status: "working", busy: true, statusChangedAtMs: world.clock.nowMsValue(),
    });
    expect(world.repo.getAlarm("alarm:r7-4")?.generation).toBe(genBefore);

    // Also verify reconnect snapshot clears activeHubTurn when terminal finished offline!
    if (w1 !== undefined) { w1.status = "idle"; w1.busy = false; }
    await world.hub.handleEvent({
      eventId: "ev:r7-4b", triggerEvent: "owner_question_answered", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "q:r7-4b",
    });
    if (w1 !== undefined) { w1.status = "idle"; w1.busy = false; }
    await world.hub.reconcileAfterReconnect();
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.activeHubTurn).toBe(false);
  } finally {
    world.close();
  }
});
