import { expect, it } from "vitest";
import { SIM_IDS } from "./hub-sim-env.ts";
import { HubSimWorld, SIM_LIMITS, SIM_SLOTS } from "./hub-sim-driver.ts";
import { buildRuleScopeKey } from "./hub-wake-rules.ts";

it("deduplicates source events, isolates per-work-group queue halts, and archives on disband", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    await world.hub.handleEvent({
      eventId: "ev:src-1", sourceKey: "webhook:delivery-99", triggerEvent: "ci_failed",
      projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-src",
    });
    await world.hub.handleEvent({
      eventId: "ev:src-2", sourceKey: "webhook:delivery-99", triggerEvent: "ci_failed",
      projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-src",
    });
    expect(world.wakeAudit.length).toBe(1);

    await world.hub.handleEvent({
      eventId: "ev:wg1-boom", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:boom", payload: { __injectSyncError: true },
    });
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.queueHalted).toBe(true);
    expect(world.repo.listEventsByStatus("halted").length).toBe(1);
    expect(world.boardAlerts.length).toBeGreaterThanOrEqual(1);

    await world.hub.handleEvent({
      eventId: "ev:wg2-ok", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg2, issueNumber: 102, subjectKey: "502:sha-ok",
    });
    expect(world.wakeAudit.some((w) => w.workGroupId === SIM_IDS.wg2)).toBe(true);

    await world.hub.disbandWorkGroup(SIM_IDS.wg2);
    expect(world.hub.getWorkGroup(SIM_IDS.wg2)?.state).toBe("disbanded");
    expect(world.hub.getRole(SIM_SLOTS.wg2Worker)?.desiredState).toBe("stopped");
    expect(world.repo.listEventsByStatus("processed").filter((e) => e.workGroupId === SIM_IDS.wg2 && e.triggerEvent !== "work_group_disbanded").length).toBe(0);
  } finally {
    world.close();
  }
});

it("replays early known facts when sub-task enters awaiting_ci without losing early ci_passed", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    await world.hub.handleEvent({
      eventId: "ev:early-ci", layer: "sub_task", triggerEvent: "ci_passed",
      projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-early",
    });
    expect(world.hub.getSubTask(SIM_IDS.wg1, 101)?.state).toBe("working");
    expect(world.wakeAudit.length).toBe(0);

    await world.hub.handleEvent({
      eventId: "ev:worker-done", layer: "sub_task", triggerEvent: "worker_completed",
      projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-early",
    });
    expect(world.hub.getSubTask(SIM_IDS.wg1, 101)?.state).toBe("awaiting_verification");
    expect(world.wakeAudit.some((w) => w.role === "verifier")).toBe(true);
  } finally {
    world.close();
  }
});

it("keeps terminal watermarks out of hub_events, detects bypass turns, and isolates alarms from bypass working", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const alarm = world.hub.armTaskAlarm({
      alarmKey: "alarm:wg1:bypass-check", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, roleSlotKey: SIM_SLOTS.wg1Worker,
    });
    world.clock.advanceBy(10_000);
    await world.emitLiveSignal({
      kind: "status", agentId: SIM_IDS.worker1,
      terminalId: world.terminals.get(SIM_IDS.worker1)?.terminalId ?? null,
      status: "working", busy: true, statusChangedAtMs: world.clock.nowMsValue(),
    });
    expect(world.repo.listEventsByStatus("processed").length).toBe(0);
    expect(world.repo.getAlarm("alarm:wg1:bypass-check")?.dueAt).toBe(alarm.dueAt);

    await world.emitLiveSignal({
      kind: "turn", agentId: SIM_IDS.worker1,
      terminalId: world.terminals.get(SIM_IDS.worker1)?.terminalId ?? null, turn: 2,
    });
    const role = world.hub.getRole(SIM_SLOTS.wg1Worker);
    expect(role?.trippedReason).toBe("bypass_turn_limit");
    expect(role?.desiredState).toBe("stopped");
    expect(role?.confirmedState).toBe("stopped");
    expect(world.repo.getAlarm("alarm:wg1:bypass-check")?.state).toBe("cancelled");
    expect(world.stopCalls).toContain(SIM_IDS.worker1);
  } finally {
    world.close();
  }
});

it("maintains a single process-wide timer, pauses alarm during waiting, and re-arms on owner_question_answered", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "waiting"; w1.busy = false; }
    world.hub.armTaskAlarm({
      alarmKey: "alarm:wg1:a1", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, roleSlotKey: SIM_SLOTS.wg1Worker, durationMs: 20_000,
    });
    world.hub.armTaskAlarm({
      alarmKey: "alarm:wg2:a2", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg2, issueNumber: 102, roleSlotKey: SIM_SLOTS.wg2Worker, durationMs: 40_000,
    });
    expect(world.clock.activeTimers().length).toBe(1);

    await world.advanceClockAndRunTimers(20_000);
    expect(world.repo.getAlarm("alarm:wg1:a1")?.state).toBe("paused_waiting");
    expect(world.wakeAudit.filter((w) => w.role === "diagnostician").length).toBe(0);

    if (w1 !== undefined) { w1.status = "idle"; w1.busy = false; }
    await world.hub.handleEvent({
      eventId: "ev:owner-ans-1", triggerEvent: "owner_question_answered",
      projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "q:1",
    });
    expect(world.repo.getAlarm("alarm:wg1:a1")?.state).toBe("armed");
    expect(world.clock.activeTimers().length).toBe(1);
  } finally {
    world.close();
  }
});

it("binds inbox to role slot across instance respawn and preserves rule counters across respawns", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "working"; w1.busy = true; }
    await world.hub.handleEvent({
      eventId: "ev:slot-1", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-slot",
    });
    expect(world.hub.listPendingInboxForSlot(SIM_SLOTS.wg1Worker).length).toBe(1);

    world.hub.registerRole({
      roleSlotKey: SIM_SLOTS.wg1Worker, agentId: SIM_IDS.worker2,
      terminalId: world.terminals.get(SIM_IDS.worker2)?.terminalId ?? null,
      projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, role: "worker",
    });
    await world.hub.drain();
    expect(world.wakeAudit.some((w) => w.targetAgentId === SIM_IDS.worker2)).toBe(true);

    const scope = buildRuleScopeKey({
      scope: "sub_task", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, targetRole: "worker",
    });
    expect(world.repo.getRuleTriggerCount(scope, "wr:ci-failed-worker")).toBe(1);
  } finally {
    world.close();
  }
});

it("retries failed external actions with backoff and emits non-recursive action_failed after retry cap", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    world.faults.failStopRole = true;
    await world.emitLiveSignal({
      kind: "turn", agentId: SIM_IDS.worker1,
      terminalId: world.terminals.get(SIM_IDS.worker1)?.terminalId ?? null, turn: 2,
    });
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.desiredState).toBe("stopped");
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.confirmedState).toBe("running");

    await world.advanceClockAndRunTimers(1_000);
    await world.advanceClockAndRunTimers(2_000);
    await world.advanceClockAndRunTimers(5_000);
    expect(world.repo.listEventsByStatus("processed").filter((e) => e.triggerEvent === "action_failed").length).toBe(1);

    await world.advanceClockAndRunTimers(SIM_LIMITS.stuckAlarmMs);
    expect(world.repo.listEventsByStatus("processed").filter((e) => e.triggerEvent === "action_failed").length).toBe(1);
  } finally {
    world.close();
  }
});
