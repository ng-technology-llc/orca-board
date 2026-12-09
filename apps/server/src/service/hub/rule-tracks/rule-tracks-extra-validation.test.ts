import { expect, it } from "vitest";
import { HubSimWorld } from "../hub-sim-driver.ts";
import type { HubTransitionRule } from "../hub-types.ts";
import {
  DEFAULT_HUB_RULES,
  InvalidWakeRuleTableError,
  validateHubRuleTable,
} from "../hub-wake-rules.ts";

function makeSubTaskRule(overrides: Partial<HubTransitionRule> & Pick<HubTransitionRule, "ruleId">): HubTransitionRule {
  return {
    layer: "sub_task",
    tracks: ["fast_track"],
    fromState: "awaiting_ci",
    triggerEvent: "ci_failed",
    toState: "rework_required",
    targetRole: "worker",
    promptTemplateKey: "wake_worker_fix_ci",
    counterScope: "sub_task",
    maxTriggerCount: null,
    ...overrides,
  };
}

function makeWorkGroupRule(overrides: Partial<HubTransitionRule> & Pick<HubTransitionRule, "ruleId">): HubTransitionRule {
  return {
    layer: "work_group",
    tracks: ["fast_track"],
    fromState: "executing",
    triggerEvent: "ci_failed",
    toState: "executing",
    targetRole: null,
    promptTemplateKey: null,
    counterScope: "work_group",
    maxTriggerCount: null,
    ...overrides,
  };
}

it("runs Tarjan cycle and counter-clear checks independently per track", () => {
  const crossTrackNotACycle: readonly HubTransitionRule[] = [
    makeSubTaskRule({
      ruleId: "wr:x-full-ab", tracks: ["full"], fromState: "working",
      triggerEvent: "worker_completed", toState: "awaiting_ci", targetRole: null, promptTemplateKey: null,
    }),
    makeSubTaskRule({
      ruleId: "wr:x-ft-ba", tracks: ["fast_track"], fromState: "awaiting_ci",
      triggerEvent: "ci_failed", toState: "working", targetRole: "worker", promptTemplateKey: "wake_worker_fix_ci",
    }),
  ];
  expect(validateHubRuleTable(crossTrackNotACycle).violations).toEqual([]);

  const ftCycleClearsCounter: readonly HubTransitionRule[] = [
    makeSubTaskRule({
      ruleId: "wr:ft-c1", fromState: "awaiting_ci", triggerEvent: "ci_failed",
      toState: "rework_required", maxTriggerCount: 2, clearsCounterScopes: ["sub_task"],
    }),
    makeSubTaskRule({
      ruleId: "wr:ft-c2", fromState: "rework_required", triggerEvent: "worker_completed",
      toState: "awaiting_ci", targetRole: null, promptTemplateKey: null,
    }),
  ];
  const clearRes = validateHubRuleTable(ftCycleClearsCounter);
  expect(clearRes.ok).toBe(false);
  expect(clearRes.violations.some((v) => v.ruleIds.includes("wr:ft-c1") && v.message.includes("must not clear counter scopes"))).toBe(true);
});

it("rejects alsoTransitionWorkGroupTo on non-sub_task layers and cross-layer same-track same-event conflicts", () => {
  const onWorkGroup = makeWorkGroupRule({ ruleId: "wr:bad-also-wg", alsoTransitionWorkGroupTo: "awaiting_final_report" });
  expect(validateHubRuleTable([onWorkGroup]).ok).toBe(false);

  const subTaskWithAlso = makeSubTaskRule({
    ruleId: "wr:st-also-conflict", maxTriggerCount: 1, alsoTransitionWorkGroupTo: "awaiting_divergence_decision",
  });
  const sameTrackSameEventWg = makeWorkGroupRule({ ruleId: "wr:wg-same-event", tracks: ["fast_track"], triggerEvent: "ci_failed" });
  const conflictRes = validateHubRuleTable([subTaskWithAlso, sameTrackSameEventWg]);
  expect(conflictRes.ok).toBe(false);
  expect(
    conflictRes.violations.some((v) => v.ruleIds.includes("wr:st-also-conflict") && v.ruleIds.includes("wr:wg-same-event")),
  ).toBe(true);

  const capAlsoConflict = makeSubTaskRule({
    ruleId: "wr:st-cap-also",
    counterGroup: {
      groupKey: "rework_cap", scope: "sub_task", maxTriggers: 1,
      onCapReached: { toState: "cancelled", alsoTransitionWorkGroupTo: "awaiting_final_report" },
    },
  });
  expect(validateHubRuleTable([capAlsoConflict, sameTrackSameEventWg]).ok).toBe(false);

  const diffTrackWg = makeWorkGroupRule({ ruleId: "wr:wg-full-only", tracks: ["full"], triggerEvent: "ci_failed" });
  const diffEventWg = makeWorkGroupRule({ ruleId: "wr:wg-other-ev", tracks: ["fast_track"], triggerEvent: "audit_passed" });
  expect(validateHubRuleTable([subTaskWithAlso, diffTrackWg, diffEventWg]).violations).toEqual([]);
});

it("rejects mismatched counterGroup definitions on the same track and missing effectHandlers at startup", () => {
  const mismatchRules: readonly HubTransitionRule[] = [
    makeSubTaskRule({
      ruleId: "wr:cg-a", fromState: "awaiting_ci", triggerEvent: "ci_failed",
      counterGroup: { groupKey: "shared_k", scope: "sub_task", maxTriggers: 1, onCapReached: "trip_breaker" },
    }),
    makeSubTaskRule({
      ruleId: "wr:cg-b", fromState: "awaiting_verification", triggerEvent: "verification_rejected",
      counterGroup: { groupKey: "shared_k", scope: "work_group", maxTriggers: 2, onCapReached: "trip_breaker" },
    }),
  ];
  expect(validateHubRuleTable(mismatchRules).ok).toBe(false);

  const rotateRule = makeSubTaskRule({
    ruleId: "wr:ft-rotate", maxTriggerCount: 1,
    effects: [{ kind: "rotate_role_slot", role: "verifier", desiredState: "running", spawnReason: "fresh_generation" }],
  });
  const lockRule = makeSubTaskRule({
    ruleId: "wr:ft-lock", fromState: "awaiting_merge", triggerEvent: "pr_merged", toState: "merged",
    targetRole: null, promptTemplateKey: null,
    counterGroup: {
      groupKey: "cap_lock", scope: "sub_task", maxTriggers: 1,
      onCapReached: { toState: "cancelled", effects: [{ kind: "release_scope_lock_and_promote" }] },
    },
  });

  expect(validateHubRuleTable([rotateRule]).ok).toBe(false);
  expect(validateHubRuleTable([lockRule]).ok).toBe(false);
  expect(() => new HubSimWorld({ rules: [...DEFAULT_HUB_RULES, rotateRule] })).toThrow(InvalidWakeRuleTableError);

  const withHandlers = validateHubRuleTable([rotateRule, lockRule], {
    effectHandlers: { rotateRoleSlotInTx: () => undefined, releaseScopeLockAndPromoteInTx: () => undefined },
  });
  expect(withHandlers.violations).toEqual([]);

  const badDesiredActionLayer = makeWorkGroupRule({
    ruleId: "wr:wg-desired-action",
    effects: [{ kind: "set_desired_action", action: "poll_ci" }],
  });
  expect(validateHubRuleTable([badDesiredActionLayer]).ok).toBe(false);
});
