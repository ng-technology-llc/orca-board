import { expect, it } from "vitest";
import { parseHubSimEnvConfig } from "./hub-sim-config.ts";
import { HubSimWorld, SIM_LIMITS, SIM_SLOTS } from "./hub-sim-driver.ts";
import { SIM_IDS } from "./hub-sim-env.ts";
import { runPropertySimulation } from "./hub-sim-runner.ts";

const simPlan = parseHubSimEnvConfig(process.env);
if (simPlan.kind === "replay") {
  it(`fast-check state machine replay (seed=${String(simPlan.seed)}, path=${simPlan.path}) holds all ADR 0021 invariants + liveness`, async () => {
    const kills = await runPropertySimulation({
      numRuns: simPlan.numRuns,
      seed: simPlan.seed,
      path: simPlan.path,
      ...(simPlan.commandsReplayPath !== undefined
        ? { commandsReplayPath: simPlan.commandsReplayPath }
        : {}),
      endOnFailure: true,
    });
    expect(kills).toBeGreaterThanOrEqual(0);
  });
} else {
  const totalRuns = simPlan.batches.reduce((sum, batch) => sum + batch.numRuns, 0);
  for (const [batchIdx, batch] of simPlan.batches.entries()) {
    const offsetSuffix = batch.path !== undefined ? `, offset=${batch.path}` : "";
    it(`fast-check state machine batch ${String(batchIdx + 1)}/${String(simPlan.batches.length)} (${String(batch.numRuns)} seeds, total ${String(totalRuns)}, seed=${String(batch.seed)}${offsetSuffix}) holds all ADR 0021 invariants + liveness with REAL mid-tx SIGKILL`, async () => {
      const kills = await runPropertySimulation({
        numRuns: batch.numRuns,
        seed: batch.seed,
        ...(batch.path !== undefined ? { path: batch.path } : {}),
      });
      expect(kills).toBeGreaterThanOrEqual(batch.numRuns >= 25 ? 11 : 0);
    });
  }
}

it("Fixed seeds R1-C03/C04/C05 (INV-1/INV-3): live+reconcile dedup, single coalesced wake, no flush to waiting/dead", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "working"; w1.busy = true; }
    await world.hub.handleEvent({
      eventId: "ev:r1-1", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-coal",
    });
    await world.hub.handleEvent({
      eventId: "ev:r1-2", triggerEvent: "owner_question_answered", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "q:coal",
    });
    if (w1 !== undefined) { w1.status = "waiting"; w1.busy = false; }
    await world.emitLiveSignal({ kind: "status", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null, status: "waiting", busy: false });
    expect(world.wakeAudit.length).toBe(0);

    if (w1 !== undefined) { w1.status = "idle"; w1.busy = false; }
    await world.emitLiveSignal({ kind: "status", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null, status: "idle", busy: false });
    expect(world.wakeAudit.length).toBe(1);
    expect(world.wakeAudit[0]?.ruleIds.length).toBe(2);

    const gh1 = world.githubItems.get(SIM_IDS.wg1);
    if (gh1 !== undefined) { gh1.ciStatus = "failed"; gh1.headSha = "sha-coal"; }
    if (w1 !== undefined) { w1.status = "idle"; w1.busy = false; }
    await world.hub.reconcileAfterReconnect();
    expect(world.wakeAudit.length).toBe(1);
    world.assertAllInvariants();
  } finally {
    world.close();
  }
});

it("Fixed seeds R1-C06/C07/C09 & R2-C11 (INV-2/INV-6): alarm re-arms on progress, deferred wake retries, GitHub degrades safely", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) { w1.status = "working"; w1.busy = true; w1.screenDigest = "scr:1"; }
    world.hub.armTaskAlarm({
      alarmKey: "alarm:r1-c06", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, roleSlotKey: SIM_SLOTS.wg1Worker,
      baseline: { statusChangedAtMs: world.clock.nowMsValue(), screenDigest: "scr:1", conversationLastWriteMs: world.clock.nowMsValue() },
    });
    if (w1 !== undefined) w1.screenDigest = "scr:2";
    await world.advanceClockAndRunTimers(SIM_LIMITS.stuckAlarmMs);
    expect(world.repo.getAlarm("alarm:r1-c06")?.state).toBe("armed");
    expect(world.wakeAudit.filter((w) => w.role === "diagnostician").length).toBe(0);

    await world.advanceClockAndRunTimers(SIM_LIMITS.stuckAlarmMs);
    expect(world.wakeAudit.filter((w) => w.role === "diagnostician").length).toBe(1);

    const a1 = world.terminals.get(SIM_IDS.auditor1);
    if (a1 !== undefined) { a1.status = "idle"; a1.busy = false; }
    world.faults.deferDispatchWake = true;
    await world.hub.handleEvent({
      eventId: "ev:defer-merge", triggerEvent: "pr_merged", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-defer",
    });
    expect(world.wakeAudit.filter((w) => w.role === "auditor").length).toBe(0);
    world.faults.deferDispatchWake = false;
    await world.advanceClockAndRunTimers(1_000);
    expect(world.wakeAudit.filter((w) => w.role === "auditor").length).toBe(1);

    world.faults.failGitHubSnapshot = true;
    const rep = await world.hub.reconcileAfterReconnect();
    expect(rep.githubReconcileOk).toBe(false);
    expect(world.hub.isReconciling()).toBe(false);
    world.assertAllInvariants();
  } finally {
    world.close();
  }
});

it("Fixed seeds R5-1/2a/2b/2c (INV-3/INV-4): atomic transition+wake, rule-cap trips role & halts wg, reset restores & unparks inbox", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    for (const n of [1, 2]) {
      if (w1 !== undefined) { w1.alive = true; w1.status = "idle"; w1.busy = false; }
      await world.hub.handleEvent({
        eventId: `ev:rej-${String(n)}`, triggerEvent: "verification_rejected",
        projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: `501:rej-${String(n)}`,
      });
    }
    // Worker is now busy (working); enqueue a ci_failed into worker1's inbox BEFORE tripping rework_limit
    await world.hub.handleEvent({
      eventId: "ev:before-trip-ci", triggerEvent: "ci_failed",
      projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-parked",
    });
    // 3rd verification_rejected exceeds maxTriggerCount=2 -> trips worker1, halts wg1, parks inbox!
    await world.hub.handleEvent({
      eventId: "ev:rej-3", triggerEvent: "verification_rejected",
      projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:rej-3",
    });
    expect(world.hub.getRole(SIM_SLOTS.wg1Worker)?.trippedReason).toBe("rework_limit");
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("halted");
    const wakesAfterTrip = world.wakeAudit.length;

    if (w1 !== undefined) { w1.alive = true; w1.status = "idle"; w1.busy = false; }
    await world.hub.resetRoleBreaker({ roleSlotKey: SIM_SLOTS.wg1Worker });
    await world.emitLiveSignal({ kind: "status", agentId: SIM_IDS.worker1, terminalId: w1?.terminalId ?? null, status: "idle", busy: false });
    expect(world.hub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("executing");
    expect(world.wakeAudit.length).toBe(wakesAfterTrip + 1);
    world.assertAllInvariants();
  } finally {
    world.close();
  }
});

it("Fixed seed R5-3a (INV-6): alarm probe completing during reconciling + SIGKILL preserves stuck detection", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    const w1 = world.terminals.get(SIM_IDS.worker1);
    if (w1 !== undefined) {
      w1.status = "working"; w1.busy = true;
      w1.statusChangedAtMs = world.clock.nowMsValue();
      w1.conversationLastWriteMs = world.clock.nowMsValue();
    }
    world.hub.armTaskAlarm({
      alarmKey: "alarm:r5-3a", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, roleSlotKey: SIM_SLOTS.wg1Worker,
      baseline: { statusChangedAtMs: world.clock.nowMsValue(), screenDigest: w1?.screenDigest ?? "scr:simw1:0", conversationLastWriteMs: world.clock.nowMsValue() },
    });
    let releaseProbe!: () => void;
    let notifyProbeEntered!: () => void;
    const probeEntered = new Promise<void>((res) => { notifyProbeEntered = res; });
    world.factProbeGate = () => new Promise<void>((res) => { releaseProbe = res; notifyProbeEntered(); });
    const tickPromise = world.advanceClockAndRunTimers(SIM_LIMITS.stuckAlarmMs + 1_000);
    await probeEntered;
    world.faults.failHerdrSnapshot = true;
    const recFail = world.hub.reconcileAfterReconnect().catch((err: unknown) => ({ ok: false, err }));
    releaseProbe();
    await Promise.all([tickPromise, recFail]);
    expect(world.repo.getAlarm("alarm:r5-3a")?.state).toBe("armed");

    world.killAndRecreateHub();
    world.faults.failHerdrSnapshot = false;
    await world.hub.start();
    expect(world.wakeAudit.filter((w) => w.role === "diagnostician").length).toBeGreaterThanOrEqual(1);
    world.assertAllInvariants();
  } finally {
    world.close();
  }
});

it("Fixed seeds R5-3b, ADR21-1 & R4-C17: stacked reconnects hold gate, bypass turn never spoofs wake confirmation, discard+re-enqueue clean", async () => {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    let releaseR1!: () => void;
    let notifyGate!: () => void;
    const gateEntered = new Promise<void>((res) => { notifyGate = res; });
    world.herdrSnapshotGate = () => new Promise<void>((res) => { releaseR1 = res; notifyGate(); });
    const r1 = world.hub.reconcileAfterReconnect();
    await gateEntered;
    world.faults.failHerdrSnapshot = true;
    const r2 = world.hub.reconcileAfterReconnect().catch((err: unknown) => ({ ok: false, err }));
    releaseR1();
    await Promise.all([r1, r2]);
    expect(world.hub.isReconciling()).toBe(true);

    const wakesBeforePost = world.wakeAudit.length;
    await world.hub.handleEvent({
      eventId: "ev:r5-3b-live", triggerEvent: "ci_passed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1, issueNumber: 101, subjectKey: "501:sha-r5-3b",
    });
    expect(world.wakeAudit.length).toBe(wakesBeforePost);
    world.faults.failHerdrSnapshot = false;
    await world.hub.reconcileAfterReconnect();
    expect(world.wakeAudit.length).toBeGreaterThan(wakesBeforePost);

    const w2 = world.terminals.get(SIM_IDS.worker2);
    if (w2 !== undefined) { w2.status = "working"; w2.busy = true; }
    await world.hub.handleEvent({
      eventId: "ev:adr21-1", triggerEvent: "ci_failed", projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg2, issueNumber: 102, subjectKey: "502:sha-adr21",
    });
    const pending = world.hub.listPendingInboxForSlot(SIM_SLOTS.wg2Worker);
    world.repo.claimPendingInboxForWake({
      roleSlotKey: SIM_SLOTS.wg2Worker, messageIds: pending.map((m) => m.messageId),
      wakeId: "wake:never-sent-before-kill", targetAgentId: SIM_IDS.worker2, nowIso: world.clock.now().toISOString(),
    });
    if (w2 !== undefined) { w2.turn = 1; w2.status = "idle"; w2.busy = false; }
    world.killAndRecreateHub();
    await world.hub.start();
    expect(world.wakeAudit.some((w) => w.targetAgentId === SIM_IDS.worker2)).toBe(true);
    expect(world.boardAlerts.some((a) => a.kind === "bypass_turns_detected" && a.agentId === SIM_IDS.worker2)).toBe(true);
    world.assertAllInvariants();
  } finally {
    world.close();
  }
});
