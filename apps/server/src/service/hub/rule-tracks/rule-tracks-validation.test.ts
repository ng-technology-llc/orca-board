import { expect, it } from "vitest";
import type { HubTransitionRule } from "../hub-types.ts";
import { DEFAULT_HUB_RULES, validateHubRuleTable } from "../hub-wake-rules.ts";
import { COMBINED_RULES, FAST_TRACK_FIXTURE_RULES, FT_GROUP_RULES } from "../sim/hub-sim-fast-track-rules.ts";

const NON_LIAISON_DEFAULTS = DEFAULT_HUB_RULES.filter((r) => r.layer !== "liaison");

function violationsTouching(rules: readonly HubTransitionRule[], ...ruleIds: readonly string[]): readonly string[] {
  return validateHubRuleTable(rules).violations
    .filter((v) => ruleIds.every((id) => v.ruleIds.some((x) => x === id)))
    .map((v) => v.message);
}

it("#260 3a① 主干 DEFAULT_HUB_RULES 里每条工作组层、小工单层规则都显式标 tracks: [\"full\"]", () => {
  expect(NON_LIAISON_DEFAULTS.length).toBeGreaterThan(0);
  const unmarked = NON_LIAISON_DEFAULTS.filter((r) => JSON.stringify(r.tracks) !== JSON.stringify(["full"]));
  expect(unmarked.map((r) => r.ruleId)).toEqual([]);
});

it("#260 3a① 标上 tracks 后 DEFAULT_HUB_RULES 仍通过 validateHubRuleTable；加上 fast_track 夹具规则的合并表也通过", () => {
  expect(validateHubRuleTable(DEFAULT_HUB_RULES).violations).toEqual([]);
  const combined = validateHubRuleTable(COMBINED_RULES);
  expect(combined.violations).toEqual([]);
  expect(combined.ok).toBe(true);
});

it("#260 3a① 工作组层或小工单层规则不写 tracks（或写空数组）时校验必报错；liaison 层规则不要求 tracks", () => {
  for (const base of NON_LIAISON_DEFAULTS.slice(0, 3)) {
    const missing = DEFAULT_HUB_RULES.map((r) => (r.ruleId === base.ruleId ? Object.assign({}, r, { tracks: undefined }) : r));
    expect(validateHubRuleTable(missing).ok, `缺 tracks 的 ${base.ruleId} 应报错`).toBe(false);
    const empty = DEFAULT_HUB_RULES.map((r) => (r.ruleId === base.ruleId ? Object.assign({}, r, { tracks: [] }) : r));
    expect(validateHubRuleTable(empty).ok, `空 tracks 的 ${base.ruleId} 应报错`).toBe(false);
  }
  const liaison = DEFAULT_HUB_RULES.filter((r) => r.layer === "liaison");
  expect(liaison.length).toBeGreaterThan(0);
  expect(validateHubRuleTable(liaison).ok).toBe(true);
});

const BASE = DEFAULT_HUB_RULES.find((r) => r.ruleId === "wr:st-ci-failed");

it("#260 3a① 同一轨道内同 (layer, triggerEvent, fromState) 配两条改状态的规则（targetRole 不同）→ validateHubRuleTable 报错", () => {
  expect(BASE).toBeDefined();
  if (BASE === undefined) return;
  const second: HubTransitionRule = {
    ...BASE, ruleId: "wr:dup-state-writer", toState: "diagnosing", targetRole: "diagnostician",
    promptTemplateKey: "wake_diagnostician_stuck",
  };
  const res = validateHubRuleTable([...DEFAULT_HUB_RULES, second]);
  expect(res.ok).toBe(false);
  expect(violationsTouching([...DEFAULT_HUB_RULES, second], "wr:st-ci-failed", "wr:dup-state-writer").length).toBeGreaterThan(0);
});

it("#260 3a① 同一轨道内同键两条改状态的规则，targetRole 相同时同样报错", () => {
  if (BASE === undefined) throw new Error("wr:st-ci-failed missing");
  const second: HubTransitionRule = { ...BASE, ruleId: "wr:dup-state-writer-same-role", toState: "diagnosing" };
  expect(validateHubRuleTable([...DEFAULT_HUB_RULES, second]).ok).toBe(false);
});

it("#260 3a① 同键两条规则里只有一条改状态、或同键规则分属不同轨道时，不应报错", () => {
  if (BASE === undefined) throw new Error("wr:st-ci-failed missing");
  const selfLoopWake: HubTransitionRule = {
    ...BASE, ruleId: "wr:keep-state-wake", toState: BASE.fromState, targetRole: "verifier",
    promptTemplateKey: "wake_verifier_judge",
  };
  expect(validateHubRuleTable([...DEFAULT_HUB_RULES, selfLoopWake]).violations).toEqual([]);
  const otherTrack: HubTransitionRule = {
    ...BASE, ruleId: "wr:other-track-writer", tracks: ["fast_track"], toState: "diagnosing",
  };
  expect(validateHubRuleTable([...DEFAULT_HUB_RULES, otherTrack]).violations).toEqual([]);
});

it("#260 3a② Tarjan 环检查：夹具里 3 条共享 counterGroup 的返工规则成环但有计数组 → 放行", () => {
  const res = validateHubRuleTable(FAST_TRACK_FIXTURE_RULES);
  expect(res.violations).toEqual([]);
  expect(res.ok).toBe(true);
  const grouped = FAST_TRACK_FIXTURE_RULES.filter((r) => r.counterGroup !== undefined);
  expect(grouped.map((r) => r.ruleId).sort()).toEqual(FT_GROUP_RULES.map((r) => r.ruleId).sort());
  expect(grouped.every((r) => r.counterGroup?.maxTriggers === 1 && r.counterGroup.groupKey === "fast_track_rework")).toBe(true);
  expect(grouped.every((r) => r.alsoTransitionWorkGroupTo !== undefined && (r.effects?.length ?? 0) > 0)).toBe(true);
});

it("#260 3a② Tarjan 环检查：把 3 条规则的 counterGroup 删掉（maxTriggerCount 也是空）→ 必报错", () => {
  const stripped = FAST_TRACK_FIXTURE_RULES.map((r) => Object.assign({}, r, { counterGroup: undefined }));
  const res = validateHubRuleTable(stripped);
  expect(res.ok).toBe(false);
  expect(res.violations.some((v) => v.ruleIds.some((id) => FT_GROUP_RULES.some((g) => g.ruleId === id)))).toBe(true);
  const combined = validateHubRuleTable([...DEFAULT_HUB_RULES, ...stripped]);
  expect(combined.ok).toBe(false);
});

it("#260 3a② 只删其中一条规则的 counterGroup，环上仍有一条没封顶的唤醒边 → 报错", () => {
  const one = FAST_TRACK_FIXTURE_RULES.map((r) =>
    r.ruleId === FT_GROUP_RULES[0].ruleId ? Object.assign({}, r, { counterGroup: undefined }) : r,
  );
  expect(validateHubRuleTable(one).ok).toBe(false);
});
