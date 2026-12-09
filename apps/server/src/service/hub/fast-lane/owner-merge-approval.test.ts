// #283 5a③：auto_merge_enabled = false 时，未经 owner_merge_approved 触发 PUT /merge 的次数为 0；
// 交办人同意合入接口在 expectedCommitSha !== sub_task.headSha、或小工单不在 awaiting_owner_merge_approval 时 100% 拒绝。
// （角色凭证调用被拒走真后台 HTTP，见 fast-lane-http.integration.test.ts。）
import { afterEach, describe, expect, it } from "vitest";
import { createSqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import { fakeSha } from "../../front-gate/merge-gate/merge-gate-fake-shapes-test-fixture.ts";
import {
  FastLaneSim, decideMerge, driveToAwaitingOwnerApproval, driveToAwaitingVerification, driveToWorking,
} from "../sim/hub-sim-fast-lane.ts";

const sims: FastLaneSim[] = [];
afterEach(() => { while (sims.length > 0) sims.pop()?.close(); });

function newSim(): FastLaneSim {
  const sim = new FastLaneSim({ openStore: createSqliteStoreBundle, autoMergeEnabled: false });
  sims.push(sim);
  return sim;
}

describe("#283 5a③ 开关关着时只有交办人点头才合", () => {
  it("#283 5a③ 合入门全过后停在 awaiting_owner_merge_approval，时钟走多久 PUT /merge 都是 0 次", async () => {
    const sim = newSim();
    await driveToAwaitingOwnerApproval(sim);
    expect(sim.events("merge_gate_passed_awaiting_owner")).toHaveLength(1);
    await sim.advance(30, 10 * 60_000);
    expect(sim.subTaskState()).toBe("awaiting_owner_merge_approval");
    expect(sim.mergeCalls).toHaveLength(0);
    expect(sim.events("merge_gate_auto_approved")).toHaveLength(0);
  });

  it("#283 5a③ expectedCommitSha 不等于当前 headSha → 拒绝，状态不变、PUT 0 次", async () => {
    const sim = newSim();
    await driveToAwaitingOwnerApproval(sim);
    const res = await decideMerge(sim, "approve", fakeSha("stale-commit"));
    await sim.settle();
    expect(res.accepted).toBe(false);
    expect(sim.subTaskState()).toBe("awaiting_owner_merge_approval");
    expect(sim.events("owner_merge_approved")).toHaveLength(0);
    expect(sim.mergeCalls).toHaveLength(0);
  });

  it("#283 5a③ 不同意也要带对的 expectedCommitSha：哈希不对拒绝、状态不变", async () => {
    const sim = newSim();
    await driveToAwaitingOwnerApproval(sim);
    const res = await decideMerge(sim, "reject", fakeSha("stale-commit"));
    expect(res.accepted).toBe(false);
    expect(sim.subTaskState()).toBe("awaiting_owner_merge_approval");
    expect(sim.events("owner_merge_rejected")).toHaveLength(0);
  });

  it.each([
    ["working", driveToWorking],
    ["awaiting_verification", driveToAwaitingVerification],
  ] as const)("#283 5a③ 小工单在 %s（不在等点头）时点头 → 拒绝，PUT 0 次", async (state, drive) => {
    const sim = newSim();
    await drive(sim);
    const before = sim.subTaskState();
    expect(before, "前提").toBe(state);
    const res = await decideMerge(sim, "approve");
    await sim.settle();
    expect(res.accepted).toBe(false);
    expect(sim.subTaskState()).toBe(before);
    expect(sim.events("owner_merge_approved")).toHaveLength(0);
    expect(sim.mergeCalls).toHaveLength(0);
  });

});

describe("#283 5a③ 合完之后与对照", () => {
  it("#283 5a③ 小工单已合完（merged）后再点头 → 拒绝，不会二次 PUT", async () => {
    const sim = newSim();
    await driveToAwaitingOwnerApproval(sim);
    expect((await decideMerge(sim, "approve")).accepted).toBe(true);
    await sim.advance(10, 60_000, () => sim.subTaskState() === "merged");
    expect(sim.subTaskState()).toBe("merged");
    const again = await decideMerge(sim, "approve");
    await sim.settle();
    expect(again.accepted).toBe(false);
    expect(sim.mergeCalls).toHaveLength(1);
  });

  it("#283 5a③ 对照：带当前 headSha 点头才进 merging 并 PUT 一次（参数固定为批准的提交）", async () => {
    const sim = newSim();
    await driveToAwaitingOwnerApproval(sim);
    expect((await decideMerge(sim, "approve")).accepted).toBe(true);
    expect(sim.events("owner_merge_approved")).toHaveLength(1);
    await sim.advance(10, 60_000, () => sim.subTaskState() === "merged");
    expect(sim.mergeCalls.map((c) => c.expectedHeadSha)).toEqual([sim.headSha]);
  });
});
