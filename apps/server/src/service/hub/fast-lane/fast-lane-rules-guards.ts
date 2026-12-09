import type { SubTaskState } from "@orca-board/contract";
import type {
  HubRuleCounterGroup,
  HubRuleEffect,
  HubTransitionRule,
} from "../hub-types.ts";

export const FAST_TRACKS = ["fast_track"] as const;

const NON_TERMINAL_NON_MERGING_STATES: readonly SubTaskState[] = [
  "queued",
  "awaiting_acceptance_tests",
  "working",
  "awaiting_ci",
  "awaiting_verification",
  "awaiting_merge",
  "awaiting_owner_merge_approval",
  "rework_required",
  "diagnosing",
];

const EXTERNAL_MERGE_GUARDED_STATES: readonly SubTaskState[] = [
  ...NON_TERMINAL_NON_MERGING_STATES,
  "merging",
];

export const TERMINAL_STOP_EFFECTS: readonly HubRuleEffect[] = [
  { kind: "cancel_alarms", target: "work_group" },
  { kind: "set_desired_action", action: null },
  { kind: "release_scope_lock_and_promote" },
];

const WORKER_STUCK_GROUP: HubRuleCounterGroup = {
  groupKey: "fast_track_stuck_stage1",
  scope: "sub_task",
  maxTriggers: 1,
  onCapReached: {
    toState: "diagnosing",
    targetRole: "diagnostician",
    promptTemplateKey: "wake_diagnostician_stuck",
    effects: [
      { kind: "cancel_alarms", target: "slot", role: "worker" },
      { kind: "arm_alarm", target: "slot", role: "diagnostician" },
    ],
  },
};

const VERIFIER_STUCK_GROUP: HubRuleCounterGroup = {
  groupKey: "fast_track_verifier_stuck_stage1",
  scope: "sub_task",
  maxTriggers: 1,
  onCapReached: {
    toState: "diagnosing",
    targetRole: "diagnostician",
    promptTemplateKey: "wake_diagnostician_stuck",
    effects: [
      { kind: "cancel_alarms", target: "slot", role: "verifier" },
      { kind: "arm_alarm", target: "slot", role: "diagnostician" },
    ],
  },
};

export const FAST_LANE_STUCK_RULES: readonly HubTransitionRule[] = [
  {
    ruleId: "wr:fl-st-stuck-working", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "working", triggerEvent: "alarm_fact_check_stuck",
    toState: "working", targetRole: "worker", promptTemplateKey: "wake_worker_rework",
    counterScope: "sub_task", maxTriggerCount: null, counterGroup: WORKER_STUCK_GROUP,
    effects: [
      { kind: "rotate_role_slot", role: "worker", desiredState: "running", spawnReason: "stuck_restart" },
      { kind: "arm_alarm", target: "slot", role: "worker" },
    ],
  },
  {
    ruleId: "wr:fl-st-stuck-rework", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "rework_required", triggerEvent: "alarm_fact_check_stuck",
    toState: "rework_required", targetRole: "worker", promptTemplateKey: "wake_worker_rework",
    counterScope: "sub_task", maxTriggerCount: null, counterGroup: WORKER_STUCK_GROUP,
    effects: [
      { kind: "rotate_role_slot", role: "worker", desiredState: "running", spawnReason: "stuck_restart" },
      { kind: "arm_alarm", target: "slot", role: "worker" },
    ],
  },
  {
    ruleId: "wr:fl-st-stuck-stage-tests", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "awaiting_acceptance_tests", triggerEvent: "alarm_fact_check_stuck",
    toState: "awaiting_acceptance_tests", targetRole: "verifier",
    promptTemplateKey: "wake_verifier_stage_tests", counterScope: "sub_task",
    maxTriggerCount: null, counterGroup: VERIFIER_STUCK_GROUP,
    effects: [
      { kind: "rotate_role_slot", role: "verifier", desiredState: "running", spawnReason: "stuck_restart" },
      { kind: "arm_alarm", target: "slot", role: "verifier" },
    ],
  },
  {
    ruleId: "wr:fl-st-stuck-verify", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "awaiting_verification", triggerEvent: "alarm_fact_check_stuck",
    toState: "awaiting_verification", targetRole: "verifier",
    promptTemplateKey: "wake_verifier_judge", counterScope: "sub_task",
    maxTriggerCount: null, counterGroup: VERIFIER_STUCK_GROUP,
    effects: [
      { kind: "rotate_role_slot", role: "verifier", desiredState: "running", spawnReason: "stuck_restart" },
      { kind: "arm_alarm", target: "slot", role: "verifier" },
    ],
  },
  {
    ruleId: "wr:fl-st-stuck-diagnosing", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "diagnosing", triggerEvent: "alarm_fact_check_stuck",
    toState: "stopped_for_owner", alsoTransitionWorkGroupTo: "stopped_for_owner",
    targetRole: null, promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: null,
    effects: TERMINAL_STOP_EFFECTS,
  },
  {
    ruleId: "wr:fl-st-diag-done", layer: "sub_task", tracks: FAST_TRACKS,
    fromState: "diagnosing", triggerEvent: "diagnosis_completed",
    toState: "stopped_for_owner", alsoTransitionWorkGroupTo: "stopped_for_owner",
    targetRole: null, promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: null,
    effects: TERMINAL_STOP_EFFECTS,
  },
];

export function buildFastLaneGuardRules(): readonly HubTransitionRule[] {
  const budgetRules: HubTransitionRule[] = NON_TERMINAL_NON_MERGING_STATES.map((state) => ({
    ruleId: `wr:fl-budget-${state}`, layer: "sub_task", tracks: FAST_TRACKS,
    fromState: state, triggerEvent: "token_budget_exceeded",
    toState: "stopped_for_owner", alsoTransitionWorkGroupTo: "stopped_for_owner",
    targetRole: null, promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: null,
    effects: TERMINAL_STOP_EFFECTS,
  }));
  const externalMergeRules: HubTransitionRule[] = EXTERNAL_MERGE_GUARDED_STATES.map((state) => ({
    ruleId: `wr:fl-ext-merge-${state}`, layer: "sub_task", tracks: FAST_TRACKS,
    fromState: state, triggerEvent: "external_unverified_merge",
    toState: "stopped_for_owner", alsoTransitionWorkGroupTo: "stopped_for_owner",
    targetRole: null, promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: null,
    effects: TERMINAL_STOP_EFFECTS,
  }));
  return [...budgetRules, ...externalMergeRules];
}
