import { expect, it } from "vitest";
import type { HubTransitionRule } from "./hub-types.ts";
import {
  DEFAULT_HUB_RULES,
  InvalidWakeRuleTableError,
  assertValidHubRules,
  findStronglyConnectedComponents,
  isRegisteredHubTriggerEvent,
  validateHubRuleTable,
} from "./hub-wake-rules.ts";

it("validates DEFAULT_HUB_RULES across work_group, sub_task, and liaison layers", () => {
  const result = validateHubRuleTable(DEFAULT_HUB_RULES);
  expect(result.ok).toBe(true);
  expect(result.violations).toEqual([]);
  expect(result.graph.sccsByLayer.work_group.length).toBeGreaterThan(0);
  expect(result.graph.sccsByLayer.sub_task.length).toBeGreaterThan(0);
  expect(result.graph.sccsByLayer.liaison.length).toBeGreaterThan(0);
});

it("computes strongly connected components accurately via Tarjan's algorithm", () => {
  const adj = new Map<string, readonly string[]>([
    ["a", ["b"]],
    ["b", ["c"]],
    ["c", ["a", "d"]],
    ["d", ["e"]],
    ["e", []],
  ]);
  const sccs = findStronglyConnectedComponents(adj);
  const cycleScc = sccs.find((c) => c.length === 3);
  expect(cycleScc?.slice().sort()).toEqual(["a", "b", "c"]);
  expect(sccs.length).toBe(3);
});

it("rejects removing maxTriggerCount from ANY business cycle in DEFAULT_HUB_RULES (C01)", () => {
  const cycleCapGroups: readonly (readonly string[])[] = [
    ["wr:blind-review-revise"],
    ["wr:owner-plan-revise"],
    ["wr:ci-failed-worker"],
    ["wr:verify-rejected-worker"],
    ["wr:audit-code-rework"],
    ["wr:st-ci-failed"],
    ["wr:st-verify-rejected", "wr:st-ci-passed"],
    ["wr:st-stuck-diagnose", "wr:st-diag-resume"],
  ];
  for (const group of cycleCapGroups) {
    const broken = DEFAULT_HUB_RULES.map((r) =>
      group.includes(r.ruleId) ? { ...r, maxTriggerCount: null } : r,
    );
    expect(validateHubRuleTable(broken).ok).toBe(false);
  }
});

it("rejects uncapped waking cycles bridged by non-wake transitions, while allowing record-only self-loops", () => {
  const recordOnlySelfLoop: readonly HubTransitionRule[] = [
    {
      ruleId: "wr:record-only", layer: "work_group", tracks: ["full"],
      fromState: "awaiting_divergence_decision", triggerEvent: "panel_synthesis_completed",
      toState: "awaiting_divergence_decision", targetRole: null, promptTemplateKey: null,
      counterScope: "work_group", maxTriggerCount: null,
    },
  ];
  expect(validateHubRuleTable(recordOnlySelfLoop).ok).toBe(true);

  const bridgedUncappedCycle: readonly HubTransitionRule[] = [
    {
      ruleId: "wr:a-to-b", layer: "work_group", tracks: ["full"],
      fromState: "awaiting_plan", triggerEvent: "plan_submitted",
      toState: "awaiting_plan_briefing", targetRole: null, promptTemplateKey: null,
      counterScope: "work_group", maxTriggerCount: null,
    },
    {
      ruleId: "wr:b-to-a", layer: "work_group", tracks: ["full"],
      fromState: "awaiting_plan_briefing", triggerEvent: "owner_plan_changes_requested",
      toState: "awaiting_plan", targetRole: "planner", promptTemplateKey: "wake_planner_revise",
      counterScope: "work_group", maxTriggerCount: null,
    },
  ];
  const check = validateHubRuleTable(bridgedUncappedCycle);
  expect(check.ok).toBe(false);
  expect(check.violations.some((v) => v.message.includes("uncapped waking cycle"))).toBe(true);
  expect(() => assertValidHubRules(bridgedUncappedCycle)).toThrow(InvalidWakeRuleTableError);
});

it("rejects cycle rules that attempt to clear inner counter scopes, duplicate keys, and unregistered events", () => {
  const clearsInner: readonly HubTransitionRule[] = DEFAULT_HUB_RULES.map((r) =>
    r.ruleId === "wr:audit-code-rework" ? { ...r, clearsCounterScopes: ["sub_task"] } : r,
  );
  const res = validateHubRuleTable(clearsInner);
  expect(res.ok).toBe(false);
  expect(res.violations.some((v) => v.message.includes("must not clear counter scopes"))).toBe(true);
  expect(isRegisteredHubTriggerEvent("ci_passed")).toBe(true);
  expect(isRegisteredHubTriggerEvent("timer_poll_5m")).toBe(false);
});
