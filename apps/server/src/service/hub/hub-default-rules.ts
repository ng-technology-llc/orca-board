import type { RoleKind, WorkGroupState } from "@orca-board/contract";
import type { HubTransitionRule } from "./hub-types.ts";

const FULL_TRACKS = ["full"] as const;

const WORK_GROUP_CORE_RULES: readonly HubTransitionRule[] = [
  {
    ruleId: "wr:issue-plan", layer: "work_group", tracks: FULL_TRACKS, fromState: "awaiting_plan",
    triggerEvent: "issue_created", toState: "awaiting_plan", targetRole: "planner",
    promptTemplateKey: "wake_planner_initial", counterScope: "work_group", maxTriggerCount: 5,
  },
  {
    ruleId: "wr:plan-blind-review", layer: "work_group", tracks: FULL_TRACKS, fromState: "awaiting_plan",
    triggerEvent: "plan_submitted", toState: "awaiting_blind_review", targetRole: "plan_reviewer",
    promptTemplateKey: "wake_plan_reviewer", counterScope: "work_group", maxTriggerCount: null,
  },
  {
    ruleId: "wr:blind-review-revise", layer: "work_group", tracks: FULL_TRACKS, fromState: "awaiting_blind_review",
    triggerEvent: "blind_review_changes_requested", toState: "awaiting_plan", targetRole: "planner",
    promptTemplateKey: "wake_planner_revise", counterScope: "work_group", maxTriggerCount: 3,
  },
  {
    ruleId: "wr:blind-review-briefing", layer: "work_group", tracks: FULL_TRACKS, fromState: "awaiting_blind_review",
    triggerEvent: "blind_review_passed", toState: "awaiting_plan_briefing", targetRole: "liaison",
    promptTemplateKey: "wake_liaison_briefing", counterScope: "work_group", maxTriggerCount: null,
  },
  {
    ruleId: "wr:briefing-submitted", layer: "work_group", tracks: FULL_TRACKS, fromState: "awaiting_plan_briefing",
    triggerEvent: "plan_briefing_submitted", toState: "awaiting_owner_approval", targetRole: null,
    promptTemplateKey: null, counterScope: "work_group", maxTriggerCount: null,
  },
  {
    ruleId: "wr:owner-plan-approved", layer: "work_group", tracks: FULL_TRACKS, fromState: "awaiting_owner_approval",
    triggerEvent: "owner_plan_approved", toState: "awaiting_scope_lock", targetRole: null,
    promptTemplateKey: null, counterScope: "work_group", maxTriggerCount: null, recordAsKnownFact: true,
  },
  {
    ruleId: "wr:owner-plan-revise", layer: "work_group", tracks: FULL_TRACKS, fromState: "awaiting_owner_approval",
    triggerEvent: "owner_plan_changes_requested", toState: "awaiting_plan", targetRole: "planner",
    promptTemplateKey: "wake_planner_owner_revise", counterScope: "work_group", maxTriggerCount: 3,
  },
  {
    ruleId: "wr:scope-acquired-tests", layer: "work_group", tracks: FULL_TRACKS, fromState: "awaiting_scope_lock",
    triggerEvent: "scope_lock_acquired", toState: "executing", targetRole: "verifier",
    promptTemplateKey: "wake_verifier_stage_tests", counterScope: "sub_task", maxTriggerCount: null, recordAsKnownFact: true,
  },
  {
    ruleId: "wr:tests-staged-worker", layer: "work_group", tracks: FULL_TRACKS, fromState: "executing",
    triggerEvent: "acceptance_tests_staged", toState: "executing", targetRole: "worker",
    promptTemplateKey: "wake_worker_start", counterScope: "sub_task", maxTriggerCount: 10, recordAsKnownFact: true,
  },
  {
    ruleId: "wr:ci-failed-worker", layer: "work_group", tracks: FULL_TRACKS, fromState: "executing",
    triggerEvent: "ci_failed", toState: "executing", targetRole: "worker",
    promptTemplateKey: "wake_worker_fix_ci", counterScope: "sub_task", maxTriggerCount: 2, recordAsKnownFact: true,
  },
  {
    ruleId: "wr:ci-passed-verify", layer: "work_group", tracks: FULL_TRACKS, fromState: "executing",
    triggerEvent: "ci_passed", toState: "executing", targetRole: "verifier",
    promptTemplateKey: "wake_verifier_judge", counterScope: "sub_task", maxTriggerCount: 10, recordAsKnownFact: true,
  },
  {
    ruleId: "wr:verify-rejected-worker", layer: "work_group", tracks: FULL_TRACKS, fromState: "executing",
    triggerEvent: "verification_rejected", toState: "executing", targetRole: "worker",
    promptTemplateKey: "wake_worker_rework", counterScope: "sub_task", maxTriggerCount: 2,
  },
  {
    ruleId: "wr:merged-audit", layer: "work_group", tracks: FULL_TRACKS, fromState: "executing",
    triggerEvent: "pr_merged", toState: "awaiting_audit", targetRole: "auditor",
    promptTemplateKey: "wake_auditor", counterScope: "work_group", maxTriggerCount: null, recordAsKnownFact: true,
  },
  {
    ruleId: "wr:audit-code-rework", layer: "work_group", tracks: FULL_TRACKS, fromState: "awaiting_audit",
    triggerEvent: "audit_failed_code", toState: "executing", targetRole: "worker",
    promptTemplateKey: "wake_worker_audit_rework", counterScope: "sub_task", maxTriggerCount: 2,
  },
  {
    ruleId: "wr:audit-plan-panel", layer: "work_group", tracks: FULL_TRACKS, fromState: "awaiting_audit",
    triggerEvent: "audit_failed_plan_or_issue", toState: "awaiting_panel_review", targetRole: "panel_reviewer",
    promptTemplateKey: "wake_panel_reviewers", counterScope: "work_group", maxTriggerCount: 1,
  },
  {
    ruleId: "wr:panel-synthesize", layer: "work_group", tracks: FULL_TRACKS, fromState: "awaiting_panel_review",
    triggerEvent: "panel_review_submitted", toState: "awaiting_divergence_decision", targetRole: "panel_synthesizer",
    promptTemplateKey: "wake_panel_synthesizer", counterScope: "work_group", maxTriggerCount: 1,
  },
  {
    ruleId: "wr:panel-synthesis-ready", layer: "work_group", tracks: FULL_TRACKS, fromState: "awaiting_divergence_decision",
    triggerEvent: "panel_synthesis_completed", toState: "awaiting_divergence_decision", targetRole: null,
    promptTemplateKey: null, counterScope: "work_group", maxTriggerCount: null,
  },
  {
    ruleId: "wr:divergence-decided-replan", layer: "work_group", tracks: FULL_TRACKS, fromState: "awaiting_divergence_decision",
    triggerEvent: "owner_divergence_decided", toState: "awaiting_plan", targetRole: "planner",
    promptTemplateKey: "wake_planner_after_panel", counterScope: "work_group", maxTriggerCount: 1,
  },
  {
    ruleId: "wr:audit-passed-report", layer: "work_group", tracks: FULL_TRACKS, fromState: "awaiting_audit",
    triggerEvent: "audit_passed", toState: "awaiting_final_report", targetRole: "liaison",
    promptTemplateKey: "wake_liaison_final_report", counterScope: "work_group", maxTriggerCount: null,
  },
  {
    ruleId: "wr:role-question-planner", layer: "work_group", tracks: FULL_TRACKS, fromState: "executing",
    triggerEvent: "role_question_asked", toState: "executing", targetRole: "planner",
    promptTemplateKey: "wake_planner_answer_question", counterScope: "work_group", maxTriggerCount: 10,
  },
  {
    ruleId: "wr:owner-answer-resume", layer: "work_group", tracks: FULL_TRACKS, fromState: "executing",
    triggerEvent: "owner_question_answered", toState: "executing", targetRole: "worker",
    promptTemplateKey: "wake_worker_resume_answer", counterScope: "sub_task", maxTriggerCount: 10,
  },
  {
    ruleId: "wr:owner-answer-planner", layer: "work_group", tracks: FULL_TRACKS, fromState: "awaiting_plan",
    triggerEvent: "owner_question_answered", toState: "awaiting_plan", targetRole: "planner",
    promptTemplateKey: "wake_planner_resume_answer", counterScope: "work_group", maxTriggerCount: 10,
  },
];

const SUB_TASK_RULES: readonly HubTransitionRule[] = [
  {
    ruleId: "wr:st-scope-tests", layer: "sub_task", tracks: FULL_TRACKS, fromState: "queued",
    triggerEvent: "scope_lock_acquired", toState: "awaiting_acceptance_tests", targetRole: "verifier",
    promptTemplateKey: "wake_verifier_stage_tests", counterScope: "sub_task", maxTriggerCount: null, recordAsKnownFact: true,
  },
  {
    ruleId: "wr:st-tests-worker", layer: "sub_task", tracks: FULL_TRACKS, fromState: "awaiting_acceptance_tests",
    triggerEvent: "acceptance_tests_staged", toState: "working", targetRole: "worker",
    promptTemplateKey: "wake_worker_start", counterScope: "sub_task", maxTriggerCount: 10, recordAsKnownFact: true,
  },
  {
    ruleId: "wr:st-worker-done", layer: "sub_task", tracks: FULL_TRACKS, fromState: "working",
    triggerEvent: "worker_completed", toState: "awaiting_ci", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: null,
  },
  {
    ruleId: "wr:st-ci-failed", layer: "sub_task", tracks: FULL_TRACKS, fromState: "awaiting_ci",
    triggerEvent: "ci_failed", toState: "rework_required", targetRole: "worker",
    promptTemplateKey: "wake_worker_fix_ci", counterScope: "sub_task", maxTriggerCount: 2, recordAsKnownFact: true,
  },
  {
    ruleId: "wr:st-rework-done", layer: "sub_task", tracks: FULL_TRACKS, fromState: "rework_required",
    triggerEvent: "worker_completed", toState: "awaiting_ci", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: null,
  },
  {
    ruleId: "wr:st-ci-passed", layer: "sub_task", tracks: FULL_TRACKS, fromState: "awaiting_ci",
    triggerEvent: "ci_passed", toState: "awaiting_verification", targetRole: "verifier",
    promptTemplateKey: "wake_verifier_judge", counterScope: "sub_task", maxTriggerCount: 10, recordAsKnownFact: true,
  },
  {
    ruleId: "wr:st-verify-passed", layer: "sub_task", tracks: FULL_TRACKS, fromState: "awaiting_verification",
    triggerEvent: "verification_passed", toState: "awaiting_merge", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: null, recordAsKnownFact: true,
  },
  {
    ruleId: "wr:st-verify-rejected", layer: "sub_task", tracks: FULL_TRACKS, fromState: "awaiting_verification",
    triggerEvent: "verification_rejected", toState: "rework_required", targetRole: "worker",
    promptTemplateKey: "wake_worker_rework", counterScope: "sub_task", maxTriggerCount: 2,
  },
  {
    ruleId: "wr:st-pr-merged", layer: "sub_task", tracks: FULL_TRACKS, fromState: "awaiting_merge",
    triggerEvent: "pr_merged", toState: "merged", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: null, recordAsKnownFact: true,
  },
  {
    ruleId: "wr:st-stuck-diagnose", layer: "sub_task", tracks: FULL_TRACKS, fromState: "working",
    triggerEvent: "alarm_fact_check_stuck", toState: "diagnosing", targetRole: "diagnostician",
    promptTemplateKey: "wake_diagnostician_stuck", counterScope: "sub_task", maxTriggerCount: 2,
  },
  {
    ruleId: "wr:st-diag-resume", layer: "sub_task", tracks: FULL_TRACKS, fromState: "diagnosing",
    triggerEvent: "diagnosis_completed", toState: "working", targetRole: "worker",
    promptTemplateKey: "wake_worker_rework", counterScope: "sub_task", maxTriggerCount: 2,
  },
];

const LIAISON_RULES: readonly HubTransitionRule[] = [
  {
    ruleId: "wr:liaison-rotation", layer: "liaison", fromState: "active",
    triggerEvent: "liaison_rotation_due", toState: "active", targetRole: "liaison",
    promptTemplateKey: "wake_liaison_rotated", counterScope: "project", maxTriggerCount: 20,
  },
  {
    ruleId: "wr:liaison-quota", layer: "liaison", fromState: "active",
    triggerEvent: "quota_exhausted_failover", toState: "active", targetRole: "liaison",
    promptTemplateKey: "wake_role_quota_resume", counterScope: "role_slot", maxTriggerCount: 5,
  },
  {
    ruleId: "wr:liaison-model-retry", layer: "liaison", fromState: "active",
    triggerEvent: "model_mismatch_retry", toState: "active", targetRole: "liaison",
    promptTemplateKey: "wake_role_model_retry", counterScope: "role_slot", maxTriggerCount: 3,
  },
  {
    ruleId: "wr:liaison-stuck", layer: "liaison", fromState: "active",
    triggerEvent: "alarm_fact_check_stuck", toState: "active", targetRole: "diagnostician",
    promptTemplateKey: "wake_diagnostician_stuck", counterScope: "project", maxTriggerCount: 2,
  },
];

const STAGE_PRIMARY_ROLES: ReadonlyArray<readonly [WorkGroupState, RoleKind, string]> = [
  ["awaiting_plan", "planner", "plan"],
  ["awaiting_blind_review", "plan_reviewer", "blind"],
  ["awaiting_plan_briefing", "liaison", "brief"],
  ["executing", "worker", "exec"],
  ["awaiting_audit", "auditor", "audit"],
  ["awaiting_panel_review", "panel_reviewer", "panel"],
  ["awaiting_divergence_decision", "panel_synthesizer", "synth"],
  ["awaiting_final_report", "liaison", "report"],
];

function buildCrossStageRecoveryRules(): readonly HubTransitionRule[] {
  const rules: HubTransitionRule[] = [];
  for (const [state, role, slug] of STAGE_PRIMARY_ROLES) {
    const isExec = state === "executing";
    rules.push(
      {
        ruleId: isExec ? "wr:stuck-diagnose" : `wr:stuck-diagnose-${slug}`,
        layer: "work_group", tracks: FULL_TRACKS,
        fromState: state,
        triggerEvent: "alarm_fact_check_stuck",
        toState: state,
        targetRole: "diagnostician",
        promptTemplateKey: "wake_diagnostician_stuck",
        counterScope: isExec ? "sub_task" : "work_group",
        maxTriggerCount: 2,
      },
      {
        ruleId: isExec ? "wr:quota-failover" : `wr:quota-failover-${slug}`,
        layer: "work_group", tracks: FULL_TRACKS,
        fromState: state,
        triggerEvent: "quota_exhausted_failover",
        toState: state,
        targetRole: role,
        promptTemplateKey: "wake_role_quota_resume",
        counterScope: "role_slot",
        maxTriggerCount: 5,
      },
      {
        ruleId: isExec ? "wr:model-mismatch-retry" : `wr:model-mismatch-retry-${slug}`,
        layer: "work_group", tracks: FULL_TRACKS,
        fromState: state,
        triggerEvent: "model_mismatch_retry",
        toState: state,
        targetRole: role,
        promptTemplateKey: "wake_role_model_retry",
        counterScope: "role_slot",
        maxTriggerCount: 3,
      },
    );
  }
  return rules;
}

/**
 * Default unified state-machine & wake-rule table (ADR 0007, ADR 0020, ADR 0021).
 */
export const DEFAULT_HUB_RULES: readonly HubTransitionRule[] = [
  ...WORK_GROUP_CORE_RULES,
  ...buildCrossStageRecoveryRules(),
  ...SUB_TASK_RULES,
  ...LIAISON_RULES,
];
