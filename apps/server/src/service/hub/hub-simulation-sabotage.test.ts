import { expect, it } from "vitest";
import {
  SimAlarmTickCmd,
  SimEventCmd,
  verifyFinalLiveness,
  type HubSimModel,
} from "./hub-sim-commands.ts";
import { HubSimWorld, SIM_SLOTS } from "./hub-sim-driver.ts";
import { SIM_IDS } from "./hub-sim-env.ts";
import { runSabotageExpectingFailure } from "./hub-sim-runner.ts";

it("Sabotage self-test M1a (dropAllWakes): disabling wake dispatch MUST turn simulation RED on INV-3", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 30, seed: 20261207, testSabotage: { dropAllWakes: true } });
  expect(detail).toMatch(/INV3_STATE_WAKE_MISMATCH|INV4_EVENT_UNSETTLED/u);
});

it("Sabotage self-test M1b (dropAllProbes): disabling alarm fact probes MUST turn simulation RED on INV-6", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 40, seed: 20261207, testSabotage: { dropAllProbes: true } });
  expect(detail).toMatch(/INV6_STUCK_AI_UNDETECTED/u);
});

it("Sabotage self-test M2 (uncoalescedWakes): splitting busy inbox into per-msg wakes MUST turn simulation RED on INV-1", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 100, seed: 20261207, testSabotage: { uncoalescedWakes: true } });
  expect(detail).toMatch(/INV1_MULTI_WAKE_ON_IDLE/u);
});

it("Sabotage self-test M3 (splitProcessingTx): splitting single sync tx into 2 txs MUST turn simulation RED on INV-3/INV-4", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 40, seed: 20261207, testSabotage: { splitProcessingTx: true } });
  expect(detail).toMatch(/INV3_STATE_WAKE_MISMATCH|INV4_EVENT_UNSETTLED/u);

  // Also verify self-loop event (ci_failed) split with mid-tx SIGKILL turns RED on INV4_EVENT_UNSETTLED
  const world = new HubSimWorld({ testSabotage: { splitProcessingTx: true } });
  try {
    await world.hub.start();
    const model: HubSimModel = { step: 0, eventCounter: 0, alarmArmed: false };
    await new SimEventCmd("ci_failed", 1, 1, 2).run(model, world);
    await expect(verifyFinalLiveness(world)).rejects.toThrow(/INV4_EVENT_UNSETTLED/u);
  } finally {
    world.close();
  }
});

it("Sabotage self-test M4 (skipCircuitBreaker): bypassing breaker/cap checks MUST turn simulation RED on INV-3 or INV-5", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 80, seed: 20261207, testSabotage: { skipCircuitBreaker: true } });
  expect(detail).toMatch(/INV3_WAKE_TRIPPED_ROLE|INV5_COUNTER_EXCEEDED_CAP/u);
});

it("Sabotage self-test N1 (splitAlarmFireTx): splitting alarm-fired + stuck-rule tx MUST turn simulation RED on INV-6 via mid-tx SIGKILL", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 100, seed: 20261207, testSabotage: { splitAlarmFireTx: true } });
  expect(detail).toMatch(/INV6_STUCK_AI_UNDETECTED/u);
});

it("Sabotage self-test N2 (splitBreakerResetTx): splitting breaker-reset + unpark/restore tx MUST turn simulation RED on INV-3 via mid-tx SIGKILL", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 100, seed: 20261207, testSabotage: { splitBreakerResetTx: true } });
  expect(detail).toMatch(/INV3_STATE_WAKE_MISMATCH|INV4_EVENT_UNSETTLED/u);
});

it("Sabotage self-test N3 (skipConfirmWakeRead): skipping conversation wakeId verification MUST turn simulation RED on INV-4 external read check", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 100, seed: 20261207, testSabotage: { skipConfirmWakeRead: true } });
  expect(detail).toMatch(/INV4_EVENT_UNSETTLED/u);
});

it("Sabotage self-test N4a (splitStateWriteTx): splitting stateWriter mutation outside runSyncTx MUST turn simulation RED via crash-wrapped stateWriter", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 80, seed: 20261207, testSabotage: { splitStateWriteTx: true } });
  expect(detail).toMatch(/INV3_STATE_WAKE_MISMATCH|INV4_EVENT_UNSETTLED/u);
});

it("Sabotage self-test N4b (omitStateWriterWrap): intentionally omitting stateWriter from crash wrapper blinds N4a so splitStateWriteTx slips through GREEN", async () => {
  const detail = await runSabotageExpectingFailure({
    numRuns: 40,
    seed: 20261207,
    testSabotage: { splitStateWriteTx: true },
    omitStateWriterWrap: true,
  });
  expect(detail).toBe("");
});

it("Sabotage self-test N4c (skipStaleWakeCheck): removing pre-dispatch state re-validation MUST turn simulation RED on INV3_WAKE_OUT_OF_STATE", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 60, seed: 36, testSabotage: { skipStaleWakeCheck: true } });
  expect(detail).toMatch(/INV3_WAKE_OUT_OF_STATE/u);
});

it("Sabotage self-test N5 (abandonProbeOnFailure): abandoning alarm fact probe after retry cap MUST turn simulation RED on INV6_STUCK_AI_UNDETECTED", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 60, seed: 101, testSabotage: { abandonProbeOnFailure: true } });
  expect(detail).toMatch(/INV6_STUCK_AI_UNDETECTED/u);
});

async function runDropThenMoveAndHaltSequence(world: HubSimWorld): Promise<void> {
  await world.hub.start();
  const w1 = world.terminals.get(SIM_IDS.worker1);
  if (w1 !== undefined) { w1.status = "waiting"; w1.busy = false; }
  await world.hub.handleEvent({
    eventId: "ev:n6a-ci", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
    workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:n6a-ci",
  });
  await world.hub.handleEvent({
    eventId: "ev:n6a-merge", triggerEvent: "pr_merged", projectId: SIM_IDS.projectId,
    workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:n6a-merge",
  });
  await world.emitLiveSignal({
    kind: "turn", agentId: SIM_IDS.auditor1,
    terminalId: world.terminals.get(SIM_IDS.auditor1)?.terminalId ?? null, turn: 3,
  });
  expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("halted");
}

it("Sabotage self-test N6a (prematureDropValidWake): clean hub stays GREEN on move+halt sequence while prematureDropValidWake turns RED", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 40, seed: 20261207, testSabotage: { prematureDropValidWake: true } });
  expect(detail).toMatch(/INV4_EVENT_UNSETTLED/u);

  // Clean hub: legitimate drop at awaiting_audit@2 followed by auditor bypass halt MUST remain GREEN!
  const clean = new HubSimWorld();
  try {
    await runDropThenMoveAndHaltSequence(clean);
    clean.assertAllInvariants();
    clean.assertFinalLiveness();
  } finally {
    clean.close();
  }

  // Sabotaged hub: illegal drop at executing@1 followed by pr_merged + halt MUST turn RED!
  const sabotaged = new HubSimWorld({ testSabotage: { prematureDropValidWake: true } });
  try {
    await runDropThenMoveAndHaltSequence(sabotaged);
    expect(() => { sabotaged.assertAllInvariants(); }).toThrow(/INV4_EVENT_UNSETTLED.*illegally dropped at shadow v/u);
    expect(() => { sabotaged.assertFinalLiveness(); }).toThrow(/INV4_EVENT_UNSETTLED.*illegally dropped at shadow v/u);
  } finally {
    sabotaged.close();
  }
});

it("Sabotage self-test N6b (prematureDropValidDiagWake): dropping a valid stuck-diagnosis wake while state is still allowed MUST turn simulation RED on INV6 even if state moves or halts later", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 100, seed: 20261207, testSabotage: { prematureDropValidDiagWake: true } });
  expect(detail).toMatch(/INV6_STUCK_AI_UNDETECTED/u);

  const world = new HubSimWorld({ testSabotage: { prematureDropValidDiagWake: true } });
  try {
    await world.hub.start();
    const model: HubSimModel = { step: 0, eventCounter: 0, alarmArmed: false };
    await new SimEventCmd("ci_failed", 1, 1).run(model, world);
    await expect(new SimAlarmTickCmd(31_000, false).run(model, world)).rejects.toThrow(
      /INV6_STUCK_AI_UNDETECTED.*illegally dropped at shadow v/u,
    );
  } finally {
    world.close();
  }

  const delayed = new HubSimWorld({ testSabotage: { prematureDropValidDiagWake: true } });
  try {
    await delayed.hub.start();
    const w1 = delayed.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "working"; w1.busy = true; }
    delayed.hub.armTaskAlarm({
      alarmKey: "alarm:n6b:wg1", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, roleSlotKey: SIM_SLOTS.wg1Worker,
    });
    await delayed.advanceClockAndRunTimers(31_000);
    await delayed.hub.handleEvent({
      eventId: "ev:n6b-merge", triggerEvent: "pr_merged", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:n6b-merge",
    });
    await delayed.emitLiveSignal({
      kind: "turn", agentId: SIM_IDS.auditor1,
      terminalId: delayed.terminals.get(SIM_IDS.auditor1)?.terminalId ?? null, turn: 3,
    });
    expect(delayed.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("halted");
    expect(() => { delayed.assertAllInvariants(); }).toThrow(/INV6_STUCK_AI_UNDETECTED.*illegally dropped at shadow v/u);
    expect(() => { delayed.assertFinalLiveness(); }).toThrow(/INV6_STUCK_AI_UNDETECTED.*illegally dropped at shadow v/u);
  } finally {
    delayed.close();
  }
});

it("Sabotage self-test N6c: silent DB drop without operation log MUST turn RED even if state moves and a later commit hits SIGKILL", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "waiting"; w1.busy = false; }
    await world.hub.handleEvent({
      eventId: "ev:n6c-ci", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:n6c-ci",
    });
    const pending = world.repo.listPendingInboxForSlot(SIM_SLOTS.wg1Worker);
    expect(pending.length).toBe(1);
    const first = pending[0];
    if (first !== undefined) {
      world.repo.dropInboxMessages({
        messageIds: [first.messageId], dropReason: "entity_state_mismatch", droppedAtIso: world.clock.now().toISOString(),
      });
    }
    world.crashController.armAfterCommits(1);
    await world.runWithKillRecovery(async () => {
      await world.hub.handleEvent({
        eventId: "ev:n6c-merge", triggerEvent: "pr_merged", projectId: SIM_IDS.projectId,
        workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:n6c-merge",
      });
    });
    expect(() => { world.assertAllInvariants(); }).toThrow(/without hub_inbox_message_dropped operation log/u);
  } finally {
    world.close();
  }
});

it("Sabotage self-test N6d: tampering Hub SQLite entity state to disbanded without events MUST turn RED immediately on commit", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const wg = world.repo.getWorkGroup(SIM_IDS.wg1);
    expect(wg).not.toBeNull();
    if (wg !== null) {
      world.stateWriter.updateWorkGroup({ ...wg, state: "disbanded", updatedAt: world.clock.now().toISOString() });
    }
    expect(() => { world.assertAllInvariants(); }).toThrow(/INV3_STATE_WAKE_MISMATCH.*diverged from shadow model/u);
  } finally {
    world.close();
  }
});

it("Sabotage self-test N6e: illegal drop while reconciling gate is closed MUST turn RED even after reconcile succeeds and advances state", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "waiting"; w1.busy = false; }
    await world.hub.handleEvent({
      eventId: "ev:n6e-ci", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:n6e-ci",
    });

    // Enter reconciling state (gate closed) and enqueue pr_merged (not processed yet!)
    world.faults.failHerdrSnapshot = true;
    await expect(world.hub.reconcileAfterReconnect()).rejects.toThrow("SIM_HERDR_UNAVAILABLE");
    expect(world.hub.isReconciling()).toBe(true);
    await world.hub.handleEvent({
      eventId: "ev:n6e-merge", triggerEvent: "pr_merged", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:n6e-merge",
    });
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("executing");

    // Illegally drop ci_failed while gate is closed and entity is still executing@1 (with op-log!)
    const pending = world.repo.listPendingInboxForSlot(SIM_SLOTS.wg1Worker);
    expect(pending.length).toBe(1);
    const first = pending[0];
    if (first !== undefined) {
      const droppedAt = world.clock.now().toISOString();
      world.repo.dropInboxMessages({
        messageIds: [first.messageId], dropReason: "entity_state_mismatch", droppedAtIso: droppedAt,
      });
      world.shadow.recordDropAudit({
        atMs: world.clock.nowMsValue(), messageId: first.messageId, lockKey: first.lockKey,
        roleSlotKey: first.roleSlotKey, ruleId: first.ruleId, dropReason: "entity_state_mismatch", droppedAt,
      });
    }

    // Now reconcile succeeds and opens gate -> pr_merged transitions wg1 to awaiting_audit@2
    world.faults.failHerdrSnapshot = false;
    await world.hub.reconcileAfterReconnect();
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("awaiting_audit");
    expect(() => { world.assertAllInvariants(); }).toThrow(/INV4_EVENT_UNSETTLED.*illegally dropped at shadow v/u);
    expect(() => { world.assertFinalLiveness(); }).toThrow(/INV4_EVENT_UNSETTLED.*illegally dropped at shadow v/u);
  } finally {
    world.close();
  }
});
