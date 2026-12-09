// #243 验收预写：合入门全分页取证。只替最底层 runApi；假 GitHub 照 REST 真实分页（per_page 默认 30、最大 100，
// Link 头 rel="next"/"last"，check-runs / actions/runs 带 total_count，PR 的 commits / changed_files 计数，compare 的 total_commits）。
// 本文件：4b②（超过 1 页且第 2 页才有问题）与「4b②补」（总数比实际拉到的多就拒；commits 第 2 页有没登记或不是 noreply 的提交）。
import { expect, it } from "vitest";
import type { FakeListing } from "./merge-gate-fake-shapes-test-fixture.ts";
import {
  addMatrixChecks,
  baselineScenario,
  rejected,
  runGate,
  useCommitChain,
  useManyFiles,
  type GateScenario,
} from "./merge-gate-scenario-test-fixture.ts";

const OUTSIDE_PATH = "apps/server/src/outside/not-in-scope.ts";

it("#243 4b② 正例：check-runs 共 105 条（超过 1 页）全部成功 → 放行", async () => {
  const scenario = baselineScenario();
  addMatrixChecks(scenario, 100);
  expect(scenario.state.checkRuns).toHaveLength(105);
  await expect(runGate(scenario)).resolves.toMatchObject({ ok: true });
});

it("#243 4b② check-runs 共 105 条，只有排在最后（第 2 页）的一条失败 → check_not_success", async () => {
  const scenario = baselineScenario();
  addMatrixChecks(scenario, 100);
  const last = scenario.state.checkRuns.pop();
  scenario.state.checkRuns.push({ name: last?.name ?? "test (shard 100)", status: "completed", conclusion: "failure", suiteId: last?.suiteId ?? 0 });
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("check_not_success"));
});

it("#243 4b② 正例：PR 改了 105 个文件（超过 1 页）全在冻结范围内 → 放行", async () => {
  const scenario = baselineScenario();
  useManyFiles(scenario, 105, null);
  expect(scenario.state.prFiles).toHaveLength(105);
  await expect(runGate(scenario)).resolves.toMatchObject({ ok: true });
});

it("#243 4b② PR 改了 105 个文件，前 104 个在范围内、排在最后（第 2 页）的一个越界 → out_of_scope_file", async () => {
  const scenario = baselineScenario();
  useManyFiles(scenario, 104, OUTSIDE_PATH);
  expect(scenario.state.prFiles).toHaveLength(105);
  expect(scenario.state.prFiles.at(-1)?.filename).toBe(OUTSIDE_PATH);
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("out_of_scope_file"));
});

it("#243 4b②补 正例：PR 含 105 个提交（超过 1 页）全部登记且 noreply → 放行", async () => {
  const scenario = baselineScenario();
  useCommitChain(scenario, 105);
  await expect(runGate(scenario)).resolves.toMatchObject({ ok: true });
});

it("#243 4b②补 PR 含 105 个提交，第 2 页上的第 103 个提交没在 front_gate_pushed_commits 登记 → commit_not_front_gated", async () => {
  const scenario = baselineScenario();
  const commits = useCommitChain(scenario, 105);
  const missing = commits[102]?.sha;
  scenario.registered = scenario.registered.filter((row) => row.sha !== missing);
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("commit_not_front_gated"));
});

it("#243 4b②补 PR 含 105 个提交，第 2 页上的第 103 个提交登记了但不是 noreply → commit_not_front_gated", async () => {
  const scenario = baselineScenario();
  const commits = useCommitChain(scenario, 105);
  const target = commits[102];
  const replaced = { sha: target?.sha ?? "", parentSha: target?.parentSha ?? "", authorEmail: "not-a-noreply-address" };
  scenario.state.prCommits[102] = replaced;
  scenario.state.compareCommits[102] = replaced;
  scenario.registered = scenario.registered.map((row) => (row.sha === replaced.sha ? { ...row, allNoreply: false } : row));
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("commit_not_front_gated"));
});

/**
 * 「被截断」：总数比能拉到的多，Link 头也只指到能拉到的为止；「少返一页」：Link 头按总数指到最后一页，但最后一页是空的。
 * 两种都只在一处接口上少，其余接口互相对得上（只有分页条数核对能挡住）。
 */
const SHORTFALL_CASES: readonly { readonly listing: FakeListing; readonly linkBasis: "served" | "declared" }[] = (
  ["check_runs", "pr_files", "pr_commits", "compare_commits", "workflow_runs"] as const
).flatMap((listing) => (["served", "declared"] as const).map((linkBasis) => ({ listing, linkBasis })));

function prepareShortfall(scenario: GateScenario, listing: FakeListing): void {
  if (listing === "check_runs") addMatrixChecks(scenario, 100);
  if (listing === "pr_files") useManyFiles(scenario, 105, null);
  if (listing === "pr_commits" || listing === "compare_commits") useCommitChain(scenario, 105);
}

it.each(SHORTFALL_CASES)(
  "#243 4b②补 分页条数核对：$listing 声明的总数比实际拉到的多 100 条（Link 按 $linkBasis）→ evidence_inconsistent",
  async ({ listing, linkBasis }) => {
    const scenario = baselineScenario();
    prepareShortfall(scenario, listing);
    scenario.state.shortfalls[listing] = { hidden: 100, linkBasis };
    await expect(runGate(scenario)).resolves.toMatchObject(rejected("evidence_inconsistent"));
  },
);

it.each(["check_runs", "pr_files", "pr_commits", "compare_commits"] as const)(
  "#243 4b②补 正例：%s 超过 1 页、总数与拉到的条数相等 → 放行",
  async (listing) => {
    const scenario = baselineScenario();
    prepareShortfall(scenario, listing);
    await expect(runGate(scenario)).resolves.toMatchObject({ ok: true });
  },
);
