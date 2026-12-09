// #283 5a⑨（第 11 条）：按 SUB_TASK_STATES 逐个枚举除终态和 merging 外的每个状态，重连快照或 inspect_for_merge 看到 PR 已合，
// 快车道一律 external_unverified_merge 进 stopped_for_owner 并有严重告警；同样输入给完整工作组，行为跟主干一样
// （主干行为 = 不接快车道的中枢跑同一份输入，两边比对）。
import { SUB_TASK_STATES, type SubTaskState } from "@orca-board/contract";
import { afterEach, describe, expect, it } from "vitest";
import { createSqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import {
  FastLaneSim, NON_TERMINAL_NON_MERGING, driveToAwaitingVerification, mergedGithubItem, seedSubTaskAt, verify,
} from "../sim/hub-sim-fast-lane.ts";

const sims: FastLaneSim[] = [];
afterEach(() => { while (sims.length > 0) sims.pop()?.close(); });

const TERMINAL: readonly SubTaskState[] = ["merged", "cancelled", "escalated_to_full_track", "stopped_for_owner"];

function newSim(withFastLane = true): FastLaneSim {
  const sim = new FastLaneSim({ openStore: createSqliteStoreBundle, withFastLane });
  sims.push(sim);
  return sim;
}

function hasCriticalAlert(sim: FastLaneSim): boolean {
  return sim.hub.listAlerts().some((a) => a.workGroupId === sim.wg && a.severity === "critical" && a.resolvedAt === null);
}

/** 完整工作组比对用的外部可见结果。 */
function outcome(sim: FastLaneSim) {
  return {
    st: sim.subTaskState(), wg: sim.wgState(),
    events: sim.events().map((e) => `${e.layer}:${e.triggerEvent}:${e.status}`).sort(),
    alerts: sim.hub.listAlerts().filter((a) => a.workGroupId === sim.wg).map((a) => `${a.kind}:${a.severity}`).sort(),
  };
}

it("#283 5a⑨ 枚举口径：除终态（merged / cancelled / escalated_to_full_track / stopped_for_owner）、halted 和 merging 外的状态都在名单里", () => {
  const expected = SUB_TASK_STATES.filter((s) => !TERMINAL.includes(s) && s !== "merging" && s !== "halted");
  expect([...NON_TERMINAL_NON_MERGING].sort()).toEqual([...expected].sort());
  for (const s of ["awaiting_acceptance_tests", "working", "awaiting_ci", "awaiting_verification", "awaiting_merge", "awaiting_owner_merge_approval", "rework_required", "diagnosing"] as const) {
    expect(NON_TERMINAL_NON_MERGING).toContain(s);
  }
});

describe("#283 5a⑨ 快车道：重连快照看到 PR 已合", () => {
  it.each(NON_TERMINAL_NON_MERGING)("#283 5a⑨ 小工单在 %s 时重连快照报 PR 已合 → external_unverified_merge 进 stopped_for_owner、严重告警", async (state) => {
    const sim = newSim();
    await seedSubTaskAt(sim, state, "fast_track");
    expect(sim.subTaskState(), "前提").toBe(state);
    sim.githubSnapshot = [mergedGithubItem(sim)];
    await sim.hub.reconcileAfterReconnect();
    await sim.settle();
    expect(sim.events("external_unverified_merge")).toHaveLength(1);
    expect(sim.subTaskState()).toBe("stopped_for_owner");
    expect(sim.wgState()).toBe("stopped_for_owner");
    expect(hasCriticalAlert(sim)).toBe(true);
  });
});

describe("#283 5a⑨ 快车道：inspect_for_merge 看到 PR 已合", () => {
  it("#283 5a⑨ awaiting_merge 下 inspect_for_merge 读到 pulls/{pr}.merged === true → external_unverified_merge 进 stopped_for_owner", async () => {
    const sim = newSim();
    await driveToAwaitingVerification(sim);
    sim.pull.merged = true;
    expect((await verify(sim, "passed")).accepted).toBe(true);
    await sim.settle();
    await sim.advance(10, 60_000, () => sim.subTaskState() !== "awaiting_merge");
    expect(sim.events("external_unverified_merge")).toHaveLength(1);
    expect(sim.subTaskState()).toBe("stopped_for_owner");
    expect(hasCriticalAlert(sim)).toBe(true);
    expect(sim.mergeCalls).toHaveLength(0);
  });
});

describe("#283 5a⑨ 完整工作组：同样输入行为跟主干一样", () => {
  it.each(NON_TERMINAL_NON_MERGING)("#283 5a⑨ 完整工作组小工单在 %s 时重连快照报 PR 已合 → 结果与不接快车道的中枢一致", async (state) => {
    const results = [];
    for (const withFastLane of [false, true]) {
      const sim = newSim(withFastLane);
      await seedSubTaskAt(sim, state, "full");
      sim.githubSnapshot = [mergedGithubItem(sim)];
      await sim.hub.reconcileAfterReconnect();
      await sim.settle();
      results.push(outcome(sim));
    }
    expect(results[0]?.events.some((e) => e.includes(":pr_merged:")), "前提：主干把快照里的已合入收成了 pr_merged 事件").toBe(true);
    expect(results[1]).toEqual(results[0]);
    expect(results[1]?.events.some((e) => e.includes("external_unverified_merge"))).toBe(false);
  });
});
