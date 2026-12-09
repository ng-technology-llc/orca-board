import { z } from "zod";
import { CapabilityNameSchema, WakeRuleIdSchema } from "../shared/collaboration-identifiers.ts";
import { WorkGroupStateSchema } from "../work-groups/work-groups.ts";
import { RoleKindSchema } from "../shared/vocabulary.ts";

/**
 * Registered hub trigger events (ADR 0007 & ADR 0020):
 * every wake rule must reference only registered events, and adding a new
 * event requires registering it here first.
 */
export const HUB_TRIGGER_EVENTS = [
  "issue_created",
  "plan_submitted",
  "blind_review_passed",
  "blind_review_changes_requested",
  "plan_briefing_submitted",
  "owner_plan_approved",
  "owner_plan_changes_requested",
  "scope_lock_acquired",
  "acceptance_tests_staged",
  "worker_completed",
  "ci_passed",
  "ci_failed",
  "verification_passed",
  "verification_rejected",
  "pr_merged",
  "audit_passed",
  "audit_failed_code",
  "audit_failed_plan_or_issue",
  "panel_review_submitted",
  "panel_synthesis_completed",
  "owner_divergence_decided",
  "role_question_asked",
  "owner_question_answered",
  "alarm_fact_check_stuck",
  "quota_exhausted_failover",
  "model_mismatch_retry",
  "diagnosis_completed",
  "liaison_rotation_due",
  "merge_gate_passed_awaiting_owner",
  "merge_gate_auto_approved",
  "merge_gate_blocked",
  "merge_gate_conflict_rework",
  "owner_merge_approved",
  "owner_merge_rejected",
  "merge_failed",
  "external_unverified_merge",
  "token_budget_exceeded",
] as const;
export const HubTriggerEventSchema = z.enum(HUB_TRIGGER_EVENTS);
export type HubTriggerEvent = z.infer<typeof HubTriggerEventSchema>;

export const WAKE_RULE_COALESCE_KEYS = [
  "work_group",
  "sub_task",
  "role_instance",
  "project",
] as const;
export const WakeRuleCoalesceKeySchema = z.enum(WAKE_RULE_COALESCE_KEYS);
export type WakeRuleCoalesceKey = z.infer<typeof WakeRuleCoalesceKeySchema>;

export const WakeRuleSchema = z.strictObject({
  ruleId: WakeRuleIdSchema,
  triggerEvent: HubTriggerEventSchema,
  fromState: WorkGroupStateSchema,
  toState: WorkGroupStateSchema,
  targetRole: RoleKindSchema,
  coalesceKey: WakeRuleCoalesceKeySchema,
  promptTemplateKey: CapabilityNameSchema,
  maxTriggerCount: z.number().int().min(1).nullable(),
  emitsEvents: z.array(HubTriggerEventSchema).max(10),
});
export type WakeRule = z.infer<typeof WakeRuleSchema>;

export const WakeRuleTableSchema = z.array(WakeRuleSchema).min(1).max(200);
export type WakeRuleTable = z.infer<typeof WakeRuleTableSchema>;

export interface WakeRuleViolation {
  readonly ruleIds: readonly string[];
  readonly message: string;
}

function buildUncappedAdjacency(
  uncappedRules: readonly WakeRule[],
): ReadonlyMap<string, readonly string[]> {
  const byId = new Map<string, string[]>();
  for (const rule of uncappedRules) {
    byId.set(rule.ruleId, []);
  }
  for (const src of uncappedRules) {
    const targets = byId.get(src.ruleId);
    if (targets === undefined) {
      continue;
    }
    const emitted = new Set<string>(src.emitsEvents);
    for (const dst of uncappedRules) {
      if (src.toState === dst.fromState && emitted.has(dst.triggerEvent)) {
        targets.push(dst.ruleId);
      }
    }
  }
  return byId;
}

function findUncappedCycle(
  adjacency: ReadonlyMap<string, readonly string[]>,
): readonly string[] | null {
  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];

  function dfs(node: string): readonly string[] | null {
    color.set(node, 1);
    stack.push(node);
    const neighbors = adjacency.get(node) ?? [];
    for (const next of neighbors) {
      const state = color.get(next) ?? 0;
      if (state === 1) {
        const idx = stack.indexOf(next);
        return [...stack.slice(idx), next];
      }
      if (state === 0) {
        const found = dfs(next);
        if (found !== null) {
          return found;
        }
      }
    }
    stack.pop();
    color.set(node, 2);
    return null;
  }

  for (const node of adjacency.keys()) {
    if ((color.get(node) ?? 0) === 0) {
      const cycle = dfs(node);
      if (cycle !== null) {
        return cycle;
      }
    }
  }
  return null;
}

/**
 * Validates a hub wake-rule table (ADR 0007 & ADR 0020):
 * 1) `ruleId` values are unique;
 * 2) Every trigger/emitted event is registered in `HUB_TRIGGER_EVENTS`;
 * 3) Every directed cycle in the wake-rule graph contains at least one rule
 *    with a positive integer `maxTriggerCount` (checked in O(V + E) by testing
 *    whether the uncapped subgraph `maxTriggerCount === null` has any cycle).
 */
export function validateWakeRuleTable(
  rules: readonly WakeRule[],
): readonly WakeRuleViolation[] {
  const violations: WakeRuleViolation[] = [];
  const registered = new Set<string>(HUB_TRIGGER_EVENTS);
  const seenIds = new Set<string>();

  for (const rule of rules) {
    if (seenIds.has(rule.ruleId)) {
      violations.push({
        ruleIds: [rule.ruleId],
        message: `duplicate wake ruleId "${rule.ruleId}"`,
      });
    }
    seenIds.add(rule.ruleId);
    if (!registered.has(rule.triggerEvent)) {
      violations.push({
        ruleIds: [rule.ruleId],
        message: `unregistered triggerEvent "${rule.triggerEvent}" in wake rule "${rule.ruleId}"`,
      });
    }
    for (const ev of rule.emitsEvents) {
      if (!registered.has(ev)) {
        violations.push({
          ruleIds: [rule.ruleId],
          message: `unregistered emitted event "${ev}" in wake rule "${rule.ruleId}"`,
        });
      }
    }
  }

  const uncapped = rules.filter(
    (r) => r.maxTriggerCount === null || r.maxTriggerCount < 1,
  );
  const uncappedCycle = findUncappedCycle(buildUncappedAdjacency(uncapped));
  if (uncappedCycle !== null) {
    violations.push({
      ruleIds: uncappedCycle,
      message: `uncapped directed cycle in wake rules (${uncappedCycle.join(" -> ")}); every cycle must include at least one positive integer maxTriggerCount`,
    });
  }
  return violations;
}
