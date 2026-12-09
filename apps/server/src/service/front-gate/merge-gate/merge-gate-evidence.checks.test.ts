// #243 验收预写：合入门核对必需检查。只替最底层 runApi；check-runs 经 check_suite.id 与 actions/runs 的
// check_suite_id、event 关联（ci.yml 对 push 与 pull_request 各产出一条同名 check）。必需检查名单用 [hub] 配置读出的默认值。
// 本文件：4b③（guard、pull_request 触发的 check）、4b④（未完成检查）、4b⑩（gitleaks、近似名不能顶替、名单从配置读）。
import { expect, it } from "vitest";
import {
  SUITE,
  baselineScenario,
  removeChecks,
  rejected,
  runGate,
  type GateScenario,
} from "./merge-gate-scenario-test-fixture.ts";

function setConclusion(scenario: GateScenario, name: string, suiteId: number, conclusion: string): void {
  scenario.state.checkRuns = scenario.state.checkRuns.map((run) =>
    run.name === name && run.suiteId === suiteId ? { ...run, status: "completed", conclusion } : run,
  );
}

function renameChecks(scenario: GateScenario, from: string, to: string): void {
  scenario.state.checkRuns = scenario.state.checkRuns.map((run) => (run.name === from ? { ...run, name: to } : run));
}

function dropSuite(scenario: GateScenario, suiteId: number): void {
  removeChecks(scenario, (run) => run.suiteId === suiteId);
  scenario.state.workflowRuns = scenario.state.workflowRuns.filter((run) => run.suiteId !== suiteId);
}

it("#243 4b③ 正例：guard（pull_request_target）、两条 check、两条 gitleaks 全部 completed/success → 放行", async () => {
  await expect(runGate(baselineScenario())).resolves.toMatchObject({ ok: true });
});

it("#243 4b③ guard 缺失 → required_check_missing", async () => {
  const scenario = baselineScenario();
  dropSuite(scenario, SUITE.guardTarget);
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("required_check_missing"));
});

it.each(["failure", "cancelled", "timed_out", "action_required", "neutral", "skipped", "stale"])(
  "#243 4b③ guard 已完成但结论是 %s（非 success）→ check_not_success",
  async (conclusion) => {
    const scenario = baselineScenario();
    setConclusion(scenario, "guard", SUITE.guardTarget, conclusion);
    await expect(runGate(scenario)).resolves.toMatchObject(rejected("check_not_success"));
  },
);

it("#243 4b③ 只有 push 触发的 check 成功，pull_request 触发的 check 缺失 → required_check_missing", async () => {
  const scenario = baselineScenario();
  dropSuite(scenario, SUITE.ciPullRequest);
  expect(scenario.state.checkRuns.filter((run) => run.name === "check")).toHaveLength(1);
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("required_check_missing"));
});

it("#243 4b③ push 触发的 check 成功，pull_request 触发的 check 失败 → check_not_success", async () => {
  const scenario = baselineScenario();
  setConclusion(scenario, "check", SUITE.ciPullRequest, "failure");
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("check_not_success"));
});

it.each(["queued", "in_progress"] as const)(
  "#243 4b④ 必需检查全绿，但另有一条 lint 检查处于 %s → check_incomplete",
  async (status) => {
    const scenario = baselineScenario();
    scenario.state.checkRuns.push({ name: "lint", status, conclusion: null, suiteId: SUITE.ciPullRequest });
    await expect(runGate(scenario)).resolves.toMatchObject(rejected("check_incomplete"));
  },
);

it("#243 4b④ 正例：另有一条 lint 检查已 completed/success → 放行", async () => {
  const scenario = baselineScenario();
  scenario.state.checkRuns.push({ name: "lint", status: "completed", conclusion: "success", suiteId: SUITE.ciPullRequest });
  await expect(runGate(scenario)).resolves.toMatchObject({ ok: true });
});

it("#243 4b⑩ gitleaks 缺失（push 与 pull_request 两条都没有）→ required_check_missing", async () => {
  const scenario = baselineScenario();
  dropSuite(scenario, SUITE.secretsPullRequest);
  dropSuite(scenario, SUITE.secretsPush);
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("required_check_missing"));
});

it("#243 4b⑩ gitleaks 已完成但非 success → check_not_success", async () => {
  const scenario = baselineScenario();
  setConclusion(scenario, "gitleaks", SUITE.secretsPullRequest, "failure");
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("check_not_success"));
});

it.each([
  { from: "check", to: "checks" },
  { from: "check", to: "ci-check" },
  { from: "guard", to: "guard-x" },
  { from: "guard", to: "pr-guard" },
  { from: "gitleaks", to: "gitleaks-scan" },
])("#243 4b⑩ 近似名不能顶替：把 $from 全部改名成 $to（且成功）→ required_check_missing", async ({ from, to }) => {
  const scenario = baselineScenario();
  renameChecks(scenario, from, to);
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("required_check_missing"));
});

it("#243 4b⑩ 必需检查名单按传入的配置判：名单多一项 pull_request 触发的 e2e、GitHub 上没有 → required_check_missing", async () => {
  const scenario = baselineScenario();
  scenario.requiredChecks = [...scenario.requiredChecks, { name: "e2e", event: "pull_request" }];
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("required_check_missing"));
});

it("#243 4b⑩ 名单多一项 e2e，但它只由 push 触发成功 → required_check_missing", async () => {
  const scenario = baselineScenario();
  scenario.requiredChecks = [...scenario.requiredChecks, { name: "e2e", event: "pull_request" }];
  scenario.state.checkRuns.push({ name: "e2e", status: "completed", conclusion: "success", suiteId: SUITE.ciPush });
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("required_check_missing"));
});

it("#243 4b⑩ 正例：名单多一项 e2e，GitHub 上有 pull_request 触发且成功的 e2e → 放行", async () => {
  const scenario = baselineScenario();
  scenario.requiredChecks = [...scenario.requiredChecks, { name: "e2e", event: "pull_request" }];
  scenario.state.checkRuns.push({ name: "e2e", status: "completed", conclusion: "success", suiteId: SUITE.ciPullRequest });
  await expect(runGate(scenario)).resolves.toMatchObject({ ok: true });
});
