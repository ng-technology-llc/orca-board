// #243 验收预写：4b⑩「必需检查名单从配置读」。名单是 [hub] 下的 merge_gate_required_checks（每项写检查名 name
// 和触发事件 event），默认值写在自带的默认配置文件里；交办人在自己的配置文件里改了就按改的读（决定第 40 条三层配置）。
// 读配置只用注入的 readFileText，不碰任何真实配置目录。
import { expect, it } from "vitest";
import { loadServerConfig } from "../../../adapters/config.ts";
import { SUITE, baselineScenario, runGate } from "./merge-gate-scenario-test-fixture.ts";

const VIRTUAL_ENV = { ORCA_HOME: "/virtual/orca-home" };

const OVERRIDE_TOML = [
  "[hub]",
  "merge_gate_required_checks = [",
  '  { name = "guard", event = "pull_request_target" },',
  '  { name = "check", event = "pull_request" },',
  '  { name = "gitleaks", event = "pull_request" },',
  '  { name = "e2e", event = "pull_request" },',
  "]",
].join("\n");

it("#243 4b⑩ 默认名单写在 [hub]：恰好 guard、check、gitleaks 三项，guard 由 pull_request_target、check 由 pull_request 触发", () => {
  const checks = loadServerConfig({ env: VIRTUAL_ENV, readFileText: () => null }).hub.merge_gate_required_checks;
  expect(checks.map((entry) => entry.name).sort((a, b) => a.localeCompare(b))).toEqual(["check", "gitleaks", "guard"]);
  expect(checks).toContainEqual(expect.objectContaining({ name: "guard", event: "pull_request_target" }));
  expect(checks).toContainEqual(expect.objectContaining({ name: "check", event: "pull_request" }));
  const gitleaks = checks.find((entry) => entry.name === "gitleaks");
  expect(typeof gitleaks?.event).toBe("string");
  expect(gitleaks?.event.length).toBeGreaterThan(0);
});

it("#243 4b⑩ 交办人在配置文件 [hub] 里改了名单 → 读出改后的名单", () => {
  const checks = loadServerConfig({ env: VIRTUAL_ENV, readFileText: () => OVERRIDE_TOML }).hub.merge_gate_required_checks;
  expect(checks).toEqual([
    expect.objectContaining({ name: "guard", event: "pull_request_target" }),
    expect.objectContaining({ name: "check", event: "pull_request" }),
    expect.objectContaining({ name: "gitleaks", event: "pull_request" }),
    expect.objectContaining({ name: "e2e", event: "pull_request" }),
  ]);
});

it("#243 4b⑩ 合入门用配置读出的名单：配置要求 e2e 而 GitHub 上没有 → required_check_missing", async () => {
  const scenario = baselineScenario();
  scenario.requiredChecks = loadServerConfig({ env: VIRTUAL_ENV, readFileText: () => OVERRIDE_TOML }).hub.merge_gate_required_checks;
  await expect(runGate(scenario)).resolves.toMatchObject({ ok: false, code: "required_check_missing" });
});

it("#243 4b⑩ 正例：配置要求 e2e，GitHub 上有 pull_request 触发且成功的 e2e → 放行", async () => {
  const scenario = baselineScenario();
  scenario.requiredChecks = loadServerConfig({ env: VIRTUAL_ENV, readFileText: () => OVERRIDE_TOML }).hub.merge_gate_required_checks;
  scenario.state.checkRuns.push({ name: "e2e", status: "completed", conclusion: "success", suiteId: SUITE.ciPullRequest });
  await expect(runGate(scenario)).resolves.toMatchObject({ ok: true });
});
