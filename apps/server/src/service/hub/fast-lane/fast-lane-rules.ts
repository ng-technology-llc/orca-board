import type { HubRuleCounterGroup, HubTransitionRule } from "../hub-types.ts";
import {
  FAST_LANE_STUCK_RULES,
  FAST_TRACKS,
  TERMINAL_STOP_EFFECTS,
  buildFastLaneGuardRules,
} from "./fast-lane-rules-guards.ts";

const IMMEDIATE_ESCALATION_BLOCK_REASONS = [
  "scope_violation",
  "protected_path",
  "max_files_exceeded",
] as const;

const FAST_LANE_STATIC_FLOW_RULES: readonly HubTransitionRule[] = [
  {
    ruleId: "wr:fl-wg-scope-acquired", layer: "work_group", tracks: FAST_TRACKS,
    fromState: "awaiting_scope_lock", triggerEvent: "scope_lock_acquired",
    toState: "executing", targetRole: null, promptTemplateKey: null,
    counterScope: "work_group", maxTriggerCount: null, recordAsKnownFact: true,
  },
  {
    ruleId: "wr:fl-st-scope-tests", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "queued", triggerEvent: "scope_lock_acquired",
    toState: "awaiting_acceptance_tests", targetRole: "verifier",
    promptTemplateKey: "wake_verifier_stage_tests", counterScope: "sub_task",
    maxTriggerCount: null, recordAsKnownFact: true,
    effects: [{ kind: "arm_alarm", target: "slot", role: "verifier" }],
  },
  {
    ruleId: "wr:fl-st-tests-worker", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "awaiting_acceptance_tests", triggerEvent: "acceptance_tests_staged",
    toState: "working", targetRole: "worker", promptTemplateKey: "wake_worker_start",
    counterScope: "sub_task", maxTriggerCount: null, recordAsKnownFact: true,
    effects: [
      { kind: "cancel_alarms", target: "slot", role: "verifier" },
      { kind: "arm_alarm", target: "slot", role: "worker" },
    ],
  },
  {
    ruleId: "wr:fl-st-worker-done", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "working", triggerEvent: "worker_completed",
    toState: "awaiting_ci", targetRole: null, promptTemplateKey: null,
    counterScope: "sub_task", maxTriggerCount: null,
    effects: [
      { kind: "cancel_alarms", target: "slot", role: "worker" },
      { kind: "set_desired_action", action: "poll_ci" },
    ],
  },
  {
    ruleId: "wr:fl-st-rework-done", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "rework_required", triggerEvent: "worker_completed",
    toState: "awaiting_ci", targetRole: null, promptTemplateKey: null,
    counterScope: "sub_task", maxTriggerCount: null,
    effects: [
      { kind: "cancel_alarms", target: "slot", role: "worker" },
      { kind: "set_desired_action", action: "poll_ci" },
    ],
  },
  {
    ruleId: "wr:fl-st-ci-passed", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "awaiting_ci", triggerEvent: "ci_passed",
    toState: "awaiting_verification", targetRole: "verifier",
    promptTemplateKey: "wake_verifier_judge", counterScope: "sub_task",
    maxTriggerCount: null, recordAsKnownFact: true,
    effects: [
      { kind: "set_desired_action", action: null },
      { kind: "rotate_role_slot", role: "verifier", desiredState: "running", spawnReason: "fresh_generation" },
      { kind: "arm_alarm", target: "slot", role: "verifier" },
    ],
  },
  {
    ruleId: "wr:fl-st-verify-passed", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "awaiting_verification", triggerEvent: "verification_passed",
    toState: "awaiting_merge", targetRole: null, promptTemplateKey: null,
    counterScope: "sub_task", maxTriggerCount: null, recordAsKnownFact: true,
    effects: [
      { kind: "cancel_alarms", target: "slot", role: "verifier" },
      { kind: "set_desired_action", action: "inspect_for_merge" },
    ],
  },
  {
    ruleId: "wr:fl-st-gate-awaiting-owner", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "awaiting_merge", triggerEvent: "merge_gate_passed_awaiting_owner",
    toState: "awaiting_owner_merge_approval", targetRole: null, promptTemplateKey: null,
    counterScope: "sub_task", maxTriggerCount: null,
    effects: [{ kind: "set_desired_action", action: null }],
  },
  {
    ruleId: "wr:fl-st-gate-auto-approved", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "awaiting_merge", triggerEvent: "merge_gate_auto_approved",
    toState: "merging", targetRole: null, promptTemplateKey: null,
    counterScope: "sub_task", maxTriggerCount: null,
    effects: [{ kind: "set_desired_action", action: "execute_rebase_merge" }],
  },
  {
    ruleId: "wr:fl-st-owner-approved", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "awaiting_owner_merge_approval", triggerEvent: "owner_merge_approved",
    toState: "merging", targetRole: null, promptTemplateKey: null,
    counterScope: "sub_task", maxTriggerCount: null,
    effects: [{ kind: "set_desired_action", action: "execute_rebase_merge" }],
  },
  {
    ruleId: "wr:fl-st-pr-merged", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "merging", triggerEvent: "pr_merged",
    toState: "merged", alsoTransitionWorkGroupTo: "disbanded",
    targetRole: null, promptTemplateKey: null,
    counterScope: "sub_task", maxTriggerCount: null, recordAsKnownFact: true,
    effects: TERMINAL_STOP_EFFECTS,
  },
  {
    ruleId: "wr:fl-st-merge-failed-inspect", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "awaiting_merge", triggerEvent: "merge_failed",
    toState: "stopped_for_owner", alsoTransitionWorkGroupTo: "stopped_for_owner",
    targetRole: null, promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: null,
    effects: TERMINAL_STOP_EFFECTS,
  },
  {
    ruleId: "wr:fl-st-merge-failed-merging", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "merging", triggerEvent: "merge_failed",
    toState: "stopped_for_owner", alsoTransitionWorkGroupTo: "stopped_for_owner",
    targetRole: null, promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: null,
    effects: TERMINAL_STOP_EFFECTS,
  },
];

function buildReworkCounterGroup(
  maxReworkRounds: number,
  immediateEscalation: boolean,
): HubRuleCounterGroup {
  return {
    groupKey: "fast_track_rework",
    scope: "sub_task",
    maxTriggers: maxReworkRounds,
    onCapReached: {
      toState: "escalated_to_full_track",
      alsoTransitionWorkGroupTo: "escalated",
      effects: TERMINAL_STOP_EFFECTS,
    },
    ...(immediateEscalation
      ? {
          immediateCapPayloadValues: {
            field: "reason",
            values: IMMEDIATE_ESCALATION_BLOCK_REASONS,
          },
        }
      : {}),
  };
}

function buildReworkRules(maxReworkRounds: number): readonly HubTransitionRule[] {
  const reworkGroup = buildReworkCounterGroup(maxReworkRounds, false);
  const blockedGroup = buildReworkCounterGroup(maxReworkRounds, true);
  return [
    {
      ruleId: "wr:fl-st-ci-failed", layer: "sub_task", tracks: FAST_TRACKS,
      fromState: "awaiting_ci", triggerEvent: "ci_failed",
      toState: "rework_required", targetRole: "worker", promptTemplateKey: "wake_worker_fix_ci",
      counterScope: "sub_task", maxTriggerCount: null, counterGroup: reworkGroup, recordAsKnownFact: true,
      effects: [{ kind: "set_desired_action", action: null }, { kind: "arm_alarm", target: "slot", role: "worker" }],
    },
    {
      ruleId: "wr:fl-st-verify-rejected", layer: "sub_task", tracks: FAST_TRACKS,
      fromState: "awaiting_verification", triggerEvent: "verification_rejected",
      toState: "rework_required", targetRole: "worker", promptTemplateKey: "wake_worker_rework",
      counterScope: "sub_task", maxTriggerCount: null, counterGroup: reworkGroup,
      effects: [{ kind: "cancel_alarms", target: "slot", role: "verifier" }, { kind: "arm_alarm", target: "slot", role: "worker" }],
    },
    {
      ruleId: "wr:fl-st-gate-blocked", layer: "sub_task", tracks: FAST_TRACKS,
      fromState: "awaiting_merge", triggerEvent: "merge_gate_blocked",
      toState: "rework_required", targetRole: "worker", promptTemplateKey: "wake_worker_rework",
      counterScope: "sub_task", maxTriggerCount: null, counterGroup: blockedGroup,
      effects: [{ kind: "set_desired_action", action: null }, { kind: "arm_alarm", target: "slot", role: "worker" }],
    },
    {
      ruleId: "wr:fl-st-owner-rejected", layer: "sub_task", tracks: FAST_TRACKS,
      fromState: "awaiting_owner_merge_approval", triggerEvent: "owner_merge_rejected",
      toState: "rework_required", targetRole: "worker", promptTemplateKey: "wake_worker_rework",
      counterScope: "sub_task", maxTriggerCount: null, counterGroup: reworkGroup,
      effects: [{ kind: "arm_alarm", target: "slot", role: "worker" }],
    },
    {
      ruleId: "wr:fl-st-merge-conflict", layer: "sub_task", tracks: FAST_TRACKS,
      fromState: "merging", triggerEvent: "merge_gate_conflict_rework",
      toState: "rework_required", targetRole: "worker", promptTemplateKey: "wake_worker_rework",
      counterScope: "sub_task", maxTriggerCount: null, counterGroup: reworkGroup,
      effects: [{ kind: "set_desired_action", action: null }, { kind: "arm_alarm", target: "slot", role: "worker" }],
    },
  ];
}

export function buildFastLaneRules(params: {
  readonly maxReworkRounds: number;
}): readonly HubTransitionRule[] {
  return [
    ...FAST_LANE_STATIC_FLOW_RULES,
    ...buildReworkRules(params.maxReworkRounds),
    ...FAST_LANE_STUCK_RULES,
    ...buildFastLaneGuardRules(),
  ];
}
