// #283 5a①：merging 下注入五类 GitHub 结局，100% 落到对应终态或返工态；滞留 merging 数 0，终态的范围锁残留 0。
// #283 5a②：PUT /merge 已在 GitHub 上成功、进程随即被杀；重启后 execute_rebase_merge 先查到 pr.merged === true 发 pr_merged，
// 重跑 compare 与二次 PUT /merge 都是 0 次。
// 合入结局只经假的 FrontGateMergePort（rebaseMerge 的返回值）和假 GitHub 的 pulls/{pr} 改写来注入。
import { afterEach, describe, expect, it } from "vitest";
import { createSqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import { countScopeLockRows } from "../../../adapters/sqlite/sqlite-scope-lock-test-fixture.ts";
import { fakeSha } from "../../front-gate/merge-gate/merge-gate-fake-shapes-test-fixture.ts";
import {
  FastLaneSim, decideMerge, driveToAwaitingOwnerApproval, killAfterMergeSucceeded, type FastLaneSimOptions,
} from "../sim/hub-sim-fast-lane.ts";

const sims: FastLaneSim[] = [];
afterEach(() => { while (sims.length > 0) sims.pop()?.close(); });

const MAX_MERGE_RETRIES = 3;

async function approvedSim(prepare: (sim: FastLaneSim) => void, options: Partial<FastLaneSimOptions> = {}): Promise<FastLaneSim> {
  const sim = new FastLaneSim({ openStore: createSqliteStoreBundle, maxMergeTransientRetries: MAX_MERGE_RETRIES, ...options });
  sims.push(sim);
  await driveToAwaitingOwnerApproval(sim);
  prepare(sim);
  const res = await decideMerge(sim, "approve");
  expect(res.accepted, "前提：交办人带当前提交哈希点头应被接受").toBe(true);
  await sim.settle();
  await sim.advance(40, 60_000, () => sim.subTaskState() !== "merging");
  await sim.settle();
  return sim;
}

function expectTerminalWithoutLock(sim: FastLaneSim, subTask: string, wg: string): void {
  expect(sim.subTaskState()).toBe(subTask);
  expect(sim.wgState()).toBe(wg);
  expect(countScopeLockRows(sim.dbFile, sim.requireWg()), "终态时该组范围锁残留应为 0").toBe(0);
}

describe("#283 5a① merging 五类完全分类出口", () => {
  it("#283 5a① 第 1 类：PUT 合入成功且 SHA 匹配 → merged、工作组解散、放锁", async () => {
    const sim = await approvedSim(() => undefined);
    expect(sim.mergeCalls).toHaveLength(1);
    expect(sim.mergeCalls[0]?.expectedHeadSha, "PUT 必须带批准时的提交哈希").toBe(sim.headSha);
    expect(sim.mergeCalls[0]?.prNumber).toBe(7);
    expectTerminalWithoutLock(sim, "merged", "disbanded");
    expect(sim.events("pr_merged").length).toBeGreaterThanOrEqual(1);
  });

  it("#283 5a① 第 2 类：GitHub 上已合但 head 与批准的提交不符 → external_unverified_merge 进 stopped_for_owner、放锁、严重告警", async () => {
    const sim = await approvedSim((s) => { s.pull.merged = true; s.pull.headSha = fakeSha("someone-else-merged"); });
    expectTerminalWithoutLock(sim, "stopped_for_owner", "stopped_for_owner");
    expect(sim.events("external_unverified_merge")).toHaveLength(1);
    expect(sim.mergeCalls, "已合入就不该再 PUT").toHaveLength(0);
    expect(sim.hub.listAlerts().some((a) => a.workGroupId === sim.wg && a.severity === "critical" && a.resolvedAt === null)).toBe(true);
  });

  it("#283 5a① 第 3 类（409）：PUT 回冲突 → merge_gate_conflict_rework 回 rework_required，不停在 merging", async () => {
    const sim = await approvedSim((s) => {
      s.mergeScript = () => ({ kind: "conflict_rework", reason: "head_sha_mismatch", status: 409 });
    });
    expect(sim.subTaskState()).toBe("rework_required");
    expect(sim.events("merge_gate_conflict_rework")).toHaveLength(1);
  });

  it("#283 5a① 第 3 类（批准后推了新提交）：PR head 漂移、未合入 → merge_gate_conflict_rework 回 rework_required", async () => {
    const sim = await approvedSim((s) => { s.pull.headSha = fakeSha("pushed-after-approval"); s.scenario.state.prHeadSha = fakeSha("pushed-after-approval"); });
    expect(sim.subTaskState()).toBe("rework_required");
    expect(sim.events("merge_gate_conflict_rework")).toHaveLength(1);
    expect(sim.mergeCalls.every((c) => c.expectedHeadSha === sim.headSha), "任何 PUT 都只能带批准的提交哈希").toBe(true);
  });

  it("#283 5a① 第 4 类：5xx 连续超过 max_merge_transient_retries → merge_failed 进 stopped_for_owner、放锁", async () => {
    const sim = await approvedSim((s) => {
      s.mergeScript = () => ({ kind: "transient", reason: "github_http_502", status: 502, retryAfterSeconds: null });
    });
    expectTerminalWithoutLock(sim, "stopped_for_owner", "stopped_for_owner");
    expect(sim.mergeCalls.length, "首次 + 最多 max_merge_transient_retries 次重试").toBe(MAX_MERGE_RETRIES + 1);
    expect(sim.events("merge_failed")).toHaveLength(1);
  });

});

describe("#283 5a① merging 五类完全分类出口（第 5 类与滞留数）", () => {
  it.each([
    ["分支保护 405 拒绝", { kind: "hard_reject", reason: "merge_blocked_blocked", status: 405 }],
    ["403 权限不足", { kind: "hard_reject", reason: "github_http_403", status: 403 }],
  ] as const)("#283 5a① 第 5 类：%s → merge_failed 进 stopped_for_owner、放锁", async (label, outcome) => {
    const sim = await approvedSim((s) => { s.mergeScript = () => outcome; });
    expectTerminalWithoutLock(sim, "stopped_for_owner", "stopped_for_owner");
    expect(sim.events("merge_failed"), label).toHaveLength(1);
  });

  it("#283 5a① 第 5 类：PR 已关闭未合 → merge_failed 进 stopped_for_owner、放锁", async () => {
    const sim = await approvedSim((s) => {
      s.pull.state = "closed"; s.pull.merged = false;
      s.mergeScript = () => ({ kind: "hard_reject", reason: "pull_state_closed", status: 405 });
    });
    expectTerminalWithoutLock(sim, "stopped_for_owner", "stopped_for_owner");
    expect(sim.events("merge_failed")).toHaveLength(1);
  });

  it("#283 5a① 五类走完后滞留 merging 的小工单数为 0", async () => {
    const outcomes = [
      (s: FastLaneSim) => { s.mergeScript = () => ({ kind: "conflict_rework", reason: "merge_conflict", status: 405 }); },
      (s: FastLaneSim) => { s.mergeScript = () => ({ kind: "hard_reject", reason: "merge_not_confirmed", status: 200 }); },
      (s: FastLaneSim) => { s.mergeScript = () => ({ kind: "transient", reason: "github_rate_limited", status: 429, retryAfterSeconds: 1 }); },
    ];
    for (const prepare of outcomes) {
      const sim = await approvedSim(prepare);
      expect(sim.subTaskState()).not.toBe("merging");
    }
  });
});

describe("#283 5a② 杀前已合，重启后先查 pr.merged", () => {
  it("#283 5a② PUT 成功后被杀，重启后发 pr_merged 进 merged；重跑 compare 0 次、二次 PUT 0 次", async () => {
    const sim = new FastLaneSim({ openStore: createSqliteStoreBundle });
    sims.push(sim);
    await driveToAwaitingOwnerApproval(sim);
    sim.mergeScript = killAfterMergeSucceeded(sim);
    await decideMerge(sim, "approve");
    await sim.settle();
    expect(sim.mergeCalls, "前提：被杀前 PUT 已发出 1 次").toHaveLength(1);
    expect(sim.pull.merged).toBe(true);

    sim.githubCalls.length = 0;
    await sim.restartAfterKill();
    await sim.advance(10, 60_000, () => sim.subTaskState() !== "merging");
    await sim.settle();

    expect(sim.subTaskState()).toBe("merged");
    expect(sim.events("pr_merged").length).toBeGreaterThanOrEqual(1);
    expect(sim.githubCalls.filter((c) => c.includes("/compare/")), "重启后不应重跑 compare").toHaveLength(0);
    expect(sim.mergeCalls, "重启后不应二次 PUT /merge").toHaveLength(1);
    expect(countScopeLockRows(sim.dbFile, sim.requireWg())).toBe(0);
  });
});
