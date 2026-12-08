import type { HubTransitionRule } from "../hub-types.ts";

export const FAST_LANE_WORK_GROUP_RULES: readonly HubTransitionRule[] = [
  {
    ruleId: "wr:fast-track-completed", layer: "work_group", fromState: "executing",
    triggerEvent: "fast_track_completed", toState: "completed", targetRole: null,
    promptTemplateKey: null, counterScope: "work_group", maxTriggerCount: null, recordAsKnownFact: true,
  },
  {
    ruleId: "wr:fast-track-escalated", layer: "work_group", fromState: "executing",
    triggerEvent: "fast_track_escalated", toState: "halted", targetRole: null,
    promptTemplateKey: null, counterScope: "work_group", maxTriggerCount: 1,
  },
  {
    ruleId: "wr:wg-step7-escalate", layer: "work_group", fromState: "executing",
    triggerEvent: "step7_escalate_owner", toState: "halted", targetRole: null,
    promptTemplateKey: null, counterScope: "work_group", maxTriggerCount: 1,
  },
];

export const FAST_LANE_SUB_TASK_RULES: readonly HubTransitionRule[] = [
  {
    ruleId: "wr:st-merge-await-owner", layer: "sub_task", fromState: "awaiting_merge",
    triggerEvent: "merge_gate_passed_awaiting_owner", toState: "awaiting_owner_merge_approval", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: null, recordAsKnownFact: true,
  },
  {
    ruleId: "wr:st-owner-merge-approved", layer: "sub_task", fromState: "awaiting_owner_merge_approval",
    triggerEvent: "owner_merge_approved", toState: "awaiting_merge", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: 5, recordAsKnownFact: true,
  },
  {
    ruleId: "wr:st-owner-merge-rejected", layer: "sub_task", fromState: "awaiting_owner_merge_approval",
    triggerEvent: "owner_merge_rejected", toState: "rework_required", targetRole: "worker",
    promptTemplateKey: "wake_worker_rework", counterScope: "sub_task", maxTriggerCount: 2,
  },
  {
    ruleId: "wr:st-step7-restart-working", layer: "sub_task", fromState: "working",
    triggerEvent: "step7_restart_requested", toState: "working", targetRole: "worker",
    promptTemplateKey: "wake_worker_rework", counterScope: "sub_task", maxTriggerCount: 1,
  },
  {
    ruleId: "wr:st-step7-restart-rework", layer: "sub_task", fromState: "rework_required",
    triggerEvent: "step7_restart_requested", toState: "working", targetRole: "worker",
    promptTemplateKey: "wake_worker_rework", counterScope: "sub_task", maxTriggerCount: 1,
  },
  {
    ruleId: "wr:st-step7-diagnose-working", layer: "sub_task", fromState: "working",
    triggerEvent: "step7_diagnose_requested", toState: "diagnosing", targetRole: "diagnostician",
    promptTemplateKey: "wake_diagnostician_stuck", counterScope: "sub_task", maxTriggerCount: 1,
  },
  {
    ruleId: "wr:st-step7-diagnose-rework", layer: "sub_task", fromState: "rework_required",
    triggerEvent: "step7_diagnose_requested", toState: "diagnosing", targetRole: "diagnostician",
    promptTemplateKey: "wake_diagnostician_stuck", counterScope: "sub_task", maxTriggerCount: 1,
  },
  {
    ruleId: "wr:st-budget-diagnose", layer: "sub_task", fromState: "working",
    triggerEvent: "token_budget_exceeded", toState: "diagnosing", targetRole: "diagnostician",
    promptTemplateKey: "wake_diagnostician_stuck", counterScope: "sub_task", maxTriggerCount: 1,
  },
  {
    ruleId: "wr:st-step7-escalate-working", layer: "sub_task", fromState: "working",
    triggerEvent: "step7_escalate_owner", toState: "halted", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: 1,
  },
  {
    ruleId: "wr:st-step7-escalate-rework", layer: "sub_task", fromState: "rework_required",
    triggerEvent: "step7_escalate_owner", toState: "halted", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: 1,
  },
  {
    ruleId: "wr:st-step7-escalate-diag", layer: "sub_task", fromState: "diagnosing",
    triggerEvent: "step7_escalate_owner", toState: "halted", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: 1,
  },
  {
    ruleId: "wr:st-ft-escalate-working", layer: "sub_task", fromState: "working",
    triggerEvent: "fast_track_escalated", toState: "escalated_to_full_track", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: 1,
  },
  {
    ruleId: "wr:st-ft-escalate-ci", layer: "sub_task", fromState: "awaiting_ci",
    triggerEvent: "fast_track_escalated", toState: "escalated_to_full_track", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: 1,
  },
  {
    ruleId: "wr:st-ft-escalate-verify", layer: "sub_task", fromState: "awaiting_verification",
    triggerEvent: "fast_track_escalated", toState: "escalated_to_full_track", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: 1,
  },
  {
    ruleId: "wr:st-ft-escalate-merge", layer: "sub_task", fromState: "awaiting_merge",
    triggerEvent: "fast_track_escalated", toState: "escalated_to_full_track", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: 1,
  },
  {
    ruleId: "wr:st-ft-escalate-owner-merge", layer: "sub_task", fromState: "awaiting_owner_merge_approval",
    triggerEvent: "fast_track_escalated", toState: "escalated_to_full_track", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: 1,
  },
  {
    ruleId: "wr:st-ft-escalate-rework", layer: "sub_task", fromState: "rework_required",
    triggerEvent: "fast_track_escalated", toState: "escalated_to_full_track", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: 1,
  },
];
