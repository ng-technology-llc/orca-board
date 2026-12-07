import { AgentIdSchema, TerminalIdSchema } from "@orca-board/contract";
import { expect, it } from "vitest";
import {
  SimAlarmTickCmd,
  SimBypassTurnCmd,
  SimEventCmd,
  SimFaultToggleCmd,
  SimReconnectCmd,
  SimTerminalStatusCmd,
  verifyFinalLiveness,
  type HubSimModel,
} from "./hub-sim-commands.ts";
import { HubSimWorld, SIM_LIMITS, SIM_SLOTS } from "./hub-sim-driver.ts";
import { SIM_IDS } from "./hub-sim-env.ts";

async function runCommandSequence(
  cmds: readonly { run(m: HubSimModel, w: HubSimWorld): Promise<void> }[],
): Promise<HubSimWorld> {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const model: HubSimModel = { step: 0, eventCounter: 0, alarmArmed: false };
    for (const cmd of cmds) {
      await cmd.run(model, world);
    }
    await verifyFinalLiveness(world);
    return world;
  } catch (err: unknown) {
    world.close();
    throw err;
  }
}

it("Repro #142 seed=36 (INV3_WAKE_OUT_OF_STATE): stale ci_failed queued while waiting must be dropped after pr_merged moves wg to awaiting_audit", async () => {
  const world = await runCommandSequence([
    new SimTerminalStatusCmd(SIM_IDS.worker1, "waiting"),
    new SimEventCmd("ci_failed", 1, 1),
    new SimEventCmd("pr_merged", 1, 1),
    new SimTerminalStatusCmd(SIM_IDS.worker1, "idle"),
  ]);
  try {
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("awaiting_audit");
    expect(world.wakeAudit.filter((w) => w.role === "worker").length).toBe(0);
    expect(world.wakeAudit.filter((w) => w.role === "auditor").length).toBe(1);
    const dropped = world.repo.listInboxByStatus("dropped");
    expect(dropped.some((m) => m.ruleId === "wr:ci-failed-worker")).toBe(true);
  } finally {
    world.close();
  }
});

it("Repro #142 seed=103 (INV3_WAKE_OUT_OF_STATE): stale ci_failed after wake fault + pr_merged + bypass turn must be dropped, not dispatched", async () => {
  const world = await runCommandSequence([
    new SimFaultToggleCmd("wake"),
    new SimEventCmd("ci_failed", 1, 1),
    new SimEventCmd("pr_merged", 1, 1),
    new SimBypassTurnCmd(SIM_IDS.worker1),
  ]);
  try {
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("awaiting_audit");
    expect(world.wakeAudit.filter((w) => w.role === "worker").length).toBe(0);
    expect(world.wakeAudit.filter((w) => w.role === "auditor").length).toBe(1);
    expect(world.repo.listInboxByStatus("dropped").some((m) => m.ruleId === "wr:ci-failed-worker")).toBe(true);
  } finally {
    world.close();
  }
});

it("Repro #142 seed=104 (INV3_WAKE_OUT_OF_STATE): stale ci_failed after wake fault + pr_merged + reconnect must be dropped, not dispatched", async () => {
  const world = await runCommandSequence([
    new SimFaultToggleCmd("wake"),
    new SimEventCmd("ci_failed", 1, 1),
    new SimEventCmd("pr_merged", 1, 1),
    new SimReconnectCmd(false),
  ]);
  try {
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("awaiting_audit");
    expect(world.wakeAudit.filter((w) => w.role === "worker").length).toBe(0);
    expect(world.wakeAudit.filter((w) => w.role === "auditor").length).toBe(1);
    expect(world.repo.listInboxByStatus("dropped").some((m) => m.ruleId === "wr:ci-failed-worker")).toBe(true);
  } finally {
    world.close();
  }
});

it("Repro #142 seed=101/102 (INV6_STUCK_AI_UNDETECTED): repeated fact probe failures must back off and still detect stuck AI once probe recovers", async () => {
  const world = await runCommandSequence([
    new SimFaultToggleCmd("probe"),
    new SimEventCmd("ci_failed", 1, 1),
    new SimAlarmTickCmd(31_000, false),
    new SimAlarmTickCmd(15_000, false),
    new SimAlarmTickCmd(15_000, false),
  ]);
  try {
    expect(world.repo.getAlarm("alarm:sim:wg1")?.state).toBe("fired");
    expect(world.wakeAudit.some((w) => w.role === "diagnostician")).toBe(true);
  } finally {
    world.close();
  }
});

it("Repro #142 probe recovery without reconnect: alarm stays armed with bounded backoff and fires after probe fault clears", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "working"; w1.busy = true; }
    world.faults.failFactProbe = true;
    world.hub.armTaskAlarm({
      alarmKey: "alarm:142:no-reconnect", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, roleSlotKey: SIM_SLOTS.wg1Worker,
    });
    await world.advanceClockAndRunTimers(31_000);
    await world.advanceClockAndRunTimers(15_000);
    await world.advanceClockAndRunTimers(15_000);
    expect(world.repo.getAlarm("alarm:142:no-reconnect")?.state).toBe("armed");
    expect(world.repo.listEventsByStatus("processed").some((e) => e.triggerEvent === "action_failed")).toBe(true);

    world.faults.failFactProbe = false;
    await world.advanceClockAndRunTimers(SIM_LIMITS.stuckAlarmMs + 5_000);
    expect(world.repo.getAlarm("alarm:142:no-reconnect")?.state).toBe("fired");
    expect(world.wakeAudit.some((w) => w.role === "diagnostician")).toBe(true);
    world.assertAllInvariants();
  } finally {
    world.close();
  }
});

it("Repro #142 breaker trip: halting wg1 must block pending liaison wake for wg1, and stale queued worker wake must drop after reset", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    const l1 = world.terminals.get(SIM_IDS.liaison1);
    if (w1 !== undefined) { w1.status = "waiting"; w1.busy = false; }
    if (l1 !== undefined) { l1.status = "working"; l1.busy = true; }

    await world.hub.handleEvent({
      eventId: "ev:142-brk-ci", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:brk-ci",
    });
    await world.hub.handleEvent({
      eventId: "ev:142-brk-merge", triggerEvent: "pr_merged", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:brk-merge",
    });
    await world.hub.handleEvent({
      eventId: "ev:142-brk-audit-ok", triggerEvent: "audit_passed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:brk-audit",
    });
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("awaiting_final_report");

    // Trip auditor1 via bypass turns -> wg1 becomes halted while liaison has a pending report wake for wg1
    await world.emitLiveSignal({
      kind: "turn", agentId: SIM_IDS.auditor1,
      terminalId: world.terminals.get(SIM_IDS.auditor1)?.terminalId ?? null, turn: 3,
    });
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("halted");

    // Liaison becomes idle while wg1 is halted -> MUST NOT wake liaison for halted wg1!
    if (l1 !== undefined) { l1.status = "idle"; l1.busy = false; }
    await world.emitLiveSignal({
      kind: "status", agentId: SIM_IDS.liaison1, terminalId: l1?.terminalId ?? null, status: "idle", busy: false,
    });
    expect(world.wakeAudit.filter((w) => w.role === "liaison").length).toBe(0);
    world.assertAllInvariants();

    // Reset breaker -> wg1 restores to awaiting_final_report; worker1 becomes idle -> stale ci_failed drops, liaison wakes!
    await world.hub.resetRoleBreaker({ roleSlotKey: SIM_SLOTS.wg1Auditor });
    if (w1 !== undefined) { w1.status = "idle"; w1.busy = false; }
    await world.emitLiveSignal({
      kind: "status", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null, status: "idle", busy: false,
    });
    expect(world.wakeAudit.filter((w) => w.role === "worker").length).toBe(0);
    expect(world.wakeAudit.filter((w) => w.role === "liaison").length).toBe(1);
    expect(world.repo.listInboxByStatus("dropped").some((m) => m.ruleId === "wr:ci-failed-worker")).toBe(true);
    world.assertAllInvariants();
  } finally {
    world.close();
  }
});

it("Repro #142 role account switch: replacing worker1 with worker1b after state moved must drop stale pending and rolled-back wakes", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "waiting"; w1.busy = false; }
    await world.hub.handleEvent({
      eventId: "ev:142-acct-ci", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:acct-ci",
    });
    await world.hub.handleEvent({
      eventId: "ev:142-acct-merge", triggerEvent: "pr_merged", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:acct-merge",
    });
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("awaiting_audit");

    // Switch account on wg1Worker slot to a fresh idle instance worker1b
    const worker1b = AgentIdSchema.parse("m1:simw1-acct2");
    const term1b = TerminalIdSchema.parse("m1:simw1-acct2");
    world.terminals.set(worker1b, {
      agentId: worker1b, terminalId: term1b, status: "idle", busy: false, alive: true,
      turn: 0, statusChangedAtMs: world.clock.nowMsValue(), screenDigest: "scr:acct2:0",
      conversationLastWriteMs: world.clock.nowMsValue(), readWakeIds: new Set<string>(),
    });
    world.hub.registerRole({
      roleSlotKey: SIM_SLOTS.wg1Worker, agentId: worker1b, terminalId: term1b,
      projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, role: "worker",
    });
    await world.hub.drain();

    expect(world.wakeAudit.filter((w) => w.targetAgentId === worker1b).length).toBe(0);
    expect(world.repo.listInboxByStatus("dropped").some((m) => m.ruleId === "wr:ci-failed-worker")).toBe(true);
    world.assertAllInvariants();
  } finally {
    world.close();
  }
});

it("Repro #142 role account switch with in-flight unconfirmed wake: rolled-back stale wake drops after state move instead of waking new account", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    world.failConfirmWakeRead = true;
    await world.hub.handleEvent({
      eventId: "ev:142-inflight-ci", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:inflight-ci",
    });
    // Wire sent to old worker1, but worker1 crashed before reading wakeId
    if (w1 !== undefined) { w1.alive = false; w1.busy = false; w1.readWakeIds.clear(); }
    world.readLockKeys.clear();
    world.failConfirmWakeRead = false;

    // Meanwhile pr_merged moves wg1 -> awaiting_audit, and worker1 switches account to worker1b
    await world.hub.handleEvent({
      eventId: "ev:142-inflight-merge", triggerEvent: "pr_merged", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:inflight-merge",
    });
    const worker1b = AgentIdSchema.parse("m1:simw1-acct3");
    const term1b = TerminalIdSchema.parse("m1:simw1-acct3");
    world.terminals.set(worker1b, {
      agentId: worker1b, terminalId: term1b, status: "idle", busy: false, alive: true,
      turn: 0, statusChangedAtMs: world.clock.nowMsValue(), screenDigest: "scr:acct3:0",
      conversationLastWriteMs: world.clock.nowMsValue(), readWakeIds: new Set<string>(),
    });
    world.hub.registerRole({
      roleSlotKey: SIM_SLOTS.wg1Worker, agentId: worker1b, terminalId: term1b,
      projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, role: "worker",
    });
    await world.advanceClockAndRunTimers(5_000);

    expect(world.wakeAudit.filter((w) => w.targetAgentId === worker1b).length).toBe(0);
    expect(world.repo.listDispatchingInbox().length).toBe(0);
    const dropped = world.repo.listInboxByStatus("dropped").find((m) => m.ruleId === "wr:ci-failed-worker");
    expect(dropped?.dropReason).toBe("entity_state_mismatch");
    expect(dropped?.droppedAt).not.toBeNull();
    world.assertAllInvariants();
  } finally {
    world.close();
  }
});

it("Repro #142 work group disbanded: pending wakes on both wg role and shared liaison must be dropped and never dispatched", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    const l1 = world.terminals.get(SIM_IDS.liaison1);
    if (w1 !== undefined) { w1.status = "working"; w1.busy = true; }
    if (l1 !== undefined) { l1.status = "working"; l1.busy = true; }

    await world.hub.handleEvent({
      eventId: "ev:142-disb-ci", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:disb-ci",
    });
    await world.hub.handleEvent({
      eventId: "ev:142-disb-merge", triggerEvent: "pr_merged", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:disb-merge",
    });
    await world.hub.handleEvent({
      eventId: "ev:142-disb-audit", triggerEvent: "audit_passed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:disb-audit",
    });
    expect(world.hub.listPendingInboxForSlot(SIM_SLOTS.liaison).length).toBe(1);

    await world.hub.disbandWorkGroup(SIM_IDS.wg1);
    if (l1 !== undefined) { l1.status = "idle"; l1.busy = false; }
    await world.emitLiveSignal({
      kind: "status", agentId: SIM_IDS.liaison1, terminalId: l1?.terminalId ?? null, status: "idle", busy: false,
    });

    expect(world.wakeAudit.filter((w) => w.role === "liaison").length).toBe(0);
    expect(world.wakeAudit.filter((w) => w.role === "worker").length).toBe(0);
    expect(world.repo.listPendingInboxForSlot(SIM_SLOTS.liaison).length).toBe(0);
    expect(world.repo.listPendingInboxForSlot(SIM_SLOTS.wg1Worker).length).toBe(0);
    const dropped = world.repo.listInboxByStatus("dropped");
    expect(dropped.some((m) => m.ruleId === "wr:audit-passed-report")).toBe(true);
    expect(dropped.some((m) => m.ruleId === "wr:ci-failed-worker")).toBe(true);
    world.assertAllInvariants();
  } finally {
    world.close();
  }
});
