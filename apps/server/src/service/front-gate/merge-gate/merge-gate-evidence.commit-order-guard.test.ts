// #283 5a⑮ 守护（#243 判单挪来）：合入门取证时「最后一个提交必须是 expectedCommitSha」单独一条提交顺序不对的用例。
// PR 的提交集合、条数、head 都没变，只是提交列表顺序不对（最后一个不是 expectedCommitSha）→ 必须拒绝。
// 4b 已合代码现在就该是绿的。
import { describe, expect, it } from "vitest";
import { baselineScenario, runGate, useCommitChain } from "./merge-gate-scenario-test-fixture.ts";

describe("#283 5a⑮ 守护：最后一个提交必须是 expectedCommitSha", () => {
  it("#283 5a⑮ 守护 对照：顺序正确的 3 个提交放行", async () => {
    const scenario = baselineScenario();
    useCommitChain(scenario, 3);
    expect(await runGate(scenario)).toEqual({ ok: true });
  });

  it("#283 5a⑮ 守护 PR 提交列表与 compare 都把 head 提交排到中间（集合不变、末个不是 expectedCommitSha）→ 拒绝", async () => {
    const scenario = baselineScenario();
    const commits = useCommitChain(scenario, 3);
    const [c1, c2, c3] = commits;
    if (c1 === undefined || c2 === undefined || c3 === undefined) throw new Error("fixture must build 3 commits");
    expect(scenario.state.headSha).toBe(c3.sha);
    scenario.state.prCommits = [c1, c3, c2];
    scenario.state.compareCommits = [c1, c3, c2];
    const res = await runGate(scenario);
    expect(res.ok).toBe(false);
  });

  it("#283 5a⑮ 守护 只有 PR 提交列表顺序错（compare 正常）→ 同样拒绝", async () => {
    const scenario = baselineScenario();
    const commits = useCommitChain(scenario, 3);
    scenario.state.prCommits = [...commits].reverse();
    const res = await runGate(scenario);
    expect(res.ok).toBe(false);
  });
});
