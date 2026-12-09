import { expect, it } from "vitest";
import {
  FT, FT_GROUP_RULES, FT_ST_AFTER_CAP, FT_WG_AFTER_CAP, FT_WG_AFTER_FIRST_HIT, FT_WORKER_SLOT,
  createFastTrackWorld, fireSubTaskEvent, inboxRowsForSubject, pathBackTo,
  type FastTrackWorld,
} from "../sim/hub-sim-fast-track-rules.ts";

function armedWorkerAlarms(env: FastTrackWorld): number {
  return env.world.repo.listAlarmsForSlot(FT_WORKER_SLOT).filter((a) => a.state === "armed").length;
}

function subTaskOf(env: FastTrackWorld) {
  const st = env.world.hub.getSubTask(FT.wg, FT.issue);
  if (st === null) throw new Error("fast_track sub-task missing");
  return st;
}

function workGroupOf(env: FastTrackWorld) {
  const wg = env.world.hub.getWorkGroup(FT.wg);
  if (wg === null) throw new Error("fast_track work group missing");
  return wg;
}

const COMBOS = FT_GROUP_RULES.flatMap((first) => FT_GROUP_RULES.map((second) => ({ first, second })));

it.each(COMBOS)(
  "#260 3a② 共享计数组 maxTriggers=1：先命中 $first.ruleId 进返工态，再命中 $second.ruleId 转上限目标态，halted 为 0",
  async ({ first, second }) => {
    const env = createFastTrackWorld({ subTaskState: first.fromState });
    try {
      await env.world.hub.start();

      await fireSubTaskEvent(env.world, first.triggerEvent, "hit1");
      expect(subTaskOf(env).state).toBe("rework_required");
      expect(workGroupOf(env).state).toBe(FT_WG_AFTER_FIRST_HIT);
      expect(subTaskOf(env).desiredAction).toBe("poll_ci");
      expect(inboxRowsForSubject(env.world, "hit1").map((m) => m.ruleId)).toEqual([first.ruleId]);
      expect(env.world.wakeAudit.filter((w) => w.workGroupId === FT.wg).length).toBe(1);
      expect(armedWorkerAlarms(env)).toBe(1);

      const path = pathBackTo(second.fromState);
      for (const [i, trigger] of path.entries()) await fireSubTaskEvent(env.world, trigger, `path${String(i)}`);
      expect(subTaskOf(env).state).toBe(second.fromState);
      const epochBeforeCap = subTaskOf(env).stateEpoch;
      const wgEpochBeforeCap = workGroupOf(env).stateEpoch;

      await fireSubTaskEvent(env.world, second.triggerEvent, "hit2");
      expect(subTaskOf(env).state).toBe(FT_ST_AFTER_CAP);
      expect(subTaskOf(env).stateEpoch).toBe(epochBeforeCap + 1);
      expect(workGroupOf(env).state).toBe(FT_WG_AFTER_CAP);
      expect(workGroupOf(env).stateEpoch).toBe(wgEpochBeforeCap + 1);
      expect(subTaskOf(env).desiredAction).toBeNull();
      expect(inboxRowsForSubject(env.world, "hit2")).toEqual([]);
      expect(armedWorkerAlarms(env)).toBe(0);

      expect(env.world.repo.listEventsByStatus("halted")).toEqual([]);
      expect(env.world.repo.listHubAlerts().filter((a) => a.kind === "circuit_breaker_tripped")).toEqual([]);
      expect(env.world.boardAlerts).toEqual([]);
      expect(env.world.repo.getRole(FT_WORKER_SLOT)?.trippedReason ?? null).toBeNull();
      expect(subTaskOf(env).state).not.toBe("halted");
      expect(workGroupOf(env).state).not.toBe("halted");

      expect(env.businessRows()).toContain(`${first.ruleId}|hit1|rework_required|0`);
      expect(env.businessRows()).toContain(`${second.ruleId}|hit2|${FT_ST_AFTER_CAP}|1`);

      expect(env.world.violations).toEqual([]);
      env.world.assertAllInvariants();
    } finally {
      env.world.close();
    }
  },
);

it("#260 3a② 声明式 effects：每条夹具规则命中后，闹钟与 desired_action 在同一事务里按声明落地", async () => {
  const env = createFastTrackWorld({ subTaskState: "awaiting_ci" });
  try {
    await env.world.hub.start();
    await fireSubTaskEvent(env.world, "ci_failed", "e1");
    expect(armedWorkerAlarms(env)).toBe(1);
    expect(subTaskOf(env).desiredAction).toBe("poll_ci");

    await fireSubTaskEvent(env.world, "worker_completed", "e2");
    expect(subTaskOf(env).state).toBe("awaiting_ci");
    expect(subTaskOf(env).desiredAction).toBeNull();

    await fireSubTaskEvent(env.world, "ci_passed", "e3");
    expect(subTaskOf(env).state).toBe("awaiting_verification");
    expect(subTaskOf(env).desiredAction).toBe("inspect_for_merge");
    expect(inboxRowsForSubject(env.world, "e3").map((m) => m.ruleId)).toEqual(["wr:ft-st-ci-passed"]);

    await fireSubTaskEvent(env.world, "verification_passed", "e4");
    expect(subTaskOf(env).state).toBe("awaiting_merge");
    expect(subTaskOf(env).desiredAction).toBe("execute_rebase_merge");
    expect(env.world.violations).toEqual([]);
    env.world.assertAllInvariants();
  } finally {
    env.world.close();
  }
});

it("#260 3a② 小工单规则声明的 alsoTransitionWorkGroupTo 只推工作组状态与纪元，不额外产生叫醒消息", async () => {
  const env = createFastTrackWorld({ subTaskState: "awaiting_ci" });
  try {
    await env.world.hub.start();
    const before = workGroupOf(env);
    await fireSubTaskEvent(env.world, "ci_failed", "wgpush");
    const after = workGroupOf(env);
    expect(after.state).toBe(FT_WG_AFTER_FIRST_HIT);
    expect(after.stateEpoch).toBe(before.stateEpoch + 1);
    expect(inboxRowsForSubject(env.world, "wgpush")).toHaveLength(1);
    const allInbox = (["pending", "dispatching", "sent", "delivered", "parked", "dropped"] as const)
      .flatMap((s) => env.world.repo.listInboxByStatus(s))
      .filter((m) => m.workGroupId === FT.wg);
    expect(allInbox).toHaveLength(1);
  } finally {
    env.world.close();
  }
});
