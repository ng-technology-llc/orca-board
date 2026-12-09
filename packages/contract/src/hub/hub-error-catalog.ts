export const SEGMENT7_ERROR_CODES = [
  "WORK_GROUP_NOT_FOUND",
  "INVALID_WORK_GROUP_STATE",
  "PLAN_REVISION_CONFLICT",
  "SCOPE_FROZEN",
  "SCOPE_CHANGE_REQUEST_NOT_FOUND",
  "ROLE_INSTANCE_NOT_FOUND",
  "ROLE_CONCURRENCY_LIMIT_REACHED",
  "PROVIDER_CAPABILITY_MISSING",
  "CROSS_PROVIDER_REQUIRED",
  "ISOLATION_CHECK_FAILED",
  "QUOTA_POOL_EXHAUSTED",
  "ROLE_QUESTION_NOT_FOUND",
  "ROLE_QUESTION_ALREADY_ANSWERED",
  "ROLE_REPORT_FORBIDDEN_FOR_ROLE",
  "REPORT_ALREADY_SEALED",
  "LIAISON_NOTES_LIMIT_REACHED",
  "LIAISON_NOTE_NOT_FOUND",
  "PANEL_REVIEW_NOT_FOUND",
  "PANEL_REVIEW_ALREADY_TRIGGERED",
  "PANEL_DIVERGENCE_NOT_FOUND",
  "OWNER_MACHINE_FORBIDDEN_FOR_ROLE",
  "OWNER_ACCOUNT_DEGRADED_REQUIRED",
] as const;

export type Segment7ErrorCode = (typeof SEGMENT7_ERROR_CODES)[number];

export const SEGMENT7_AI_HINT_CODES = [
  "verify_work_group_id",
  "check_work_group_state",
  "refresh_work_group",
  "request_scope_change",
  "verify_role_instance_id",
  "wait_for_role_slot",
  "check_provider_capabilities",
  "check_model_table",
  "resolve_isolation_check",
  "verify_role_question_id",
  "refresh_role_questions",
  "use_allowed_report_kind",
  "consolidate_liaison_notes",
  "refresh_liaison_dossier",
  "use_ai_account_machine",
] as const;

export type Segment7AiHintCode = (typeof SEGMENT7_AI_HINT_CODES)[number];

export const SEGMENT7_ERROR_MESSAGE_I18N_KEYS = {
  WORK_GROUP_NOT_FOUND: "errors.message.work_group_not_found",
  INVALID_WORK_GROUP_STATE: "errors.message.invalid_work_group_state",
  PLAN_REVISION_CONFLICT: "errors.message.plan_revision_conflict",
  SCOPE_FROZEN: "errors.message.scope_frozen",
  SCOPE_CHANGE_REQUEST_NOT_FOUND:
    "errors.message.scope_change_request_not_found",
  ROLE_INSTANCE_NOT_FOUND: "errors.message.role_instance_not_found",
  ROLE_CONCURRENCY_LIMIT_REACHED:
    "errors.message.role_concurrency_limit_reached",
  PROVIDER_CAPABILITY_MISSING: "errors.message.provider_capability_missing",
  CROSS_PROVIDER_REQUIRED: "errors.message.cross_provider_required",
  ISOLATION_CHECK_FAILED: "errors.message.isolation_check_failed",
  QUOTA_POOL_EXHAUSTED: "errors.message.quota_pool_exhausted",
  ROLE_QUESTION_NOT_FOUND: "errors.message.role_question_not_found",
  ROLE_QUESTION_ALREADY_ANSWERED:
    "errors.message.role_question_already_answered",
  ROLE_REPORT_FORBIDDEN_FOR_ROLE:
    "errors.message.role_report_forbidden_for_role",
  REPORT_ALREADY_SEALED: "errors.message.report_already_sealed",
  LIAISON_NOTES_LIMIT_REACHED: "errors.message.liaison_notes_limit_reached",
  LIAISON_NOTE_NOT_FOUND: "errors.message.liaison_note_not_found",
  PANEL_REVIEW_NOT_FOUND: "errors.message.panel_review_not_found",
  PANEL_REVIEW_ALREADY_TRIGGERED:
    "errors.message.panel_review_already_triggered",
  PANEL_DIVERGENCE_NOT_FOUND: "errors.message.panel_divergence_not_found",
  OWNER_MACHINE_FORBIDDEN_FOR_ROLE:
    "errors.message.owner_machine_forbidden_for_role",
  OWNER_ACCOUNT_DEGRADED_REQUIRED:
    "errors.message.owner_account_degraded_required",
} as const satisfies Readonly<
  Record<Segment7ErrorCode, `errors.message.${string}`>
>;

export const SEGMENT7_AI_HINT_I18N_KEYS = {
  verify_work_group_id: "errors.hint.verify_work_group_id",
  check_work_group_state: "errors.hint.check_work_group_state",
  refresh_work_group: "errors.hint.refresh_work_group",
  request_scope_change: "errors.hint.request_scope_change",
  verify_role_instance_id: "errors.hint.verify_role_instance_id",
  wait_for_role_slot: "errors.hint.wait_for_role_slot",
  check_provider_capabilities: "errors.hint.check_provider_capabilities",
  check_model_table: "errors.hint.check_model_table",
  resolve_isolation_check: "errors.hint.resolve_isolation_check",
  verify_role_question_id: "errors.hint.verify_role_question_id",
  refresh_role_questions: "errors.hint.refresh_role_questions",
  use_allowed_report_kind: "errors.hint.use_allowed_report_kind",
  consolidate_liaison_notes: "errors.hint.consolidate_liaison_notes",
  refresh_liaison_dossier: "errors.hint.refresh_liaison_dossier",
  use_ai_account_machine: "errors.hint.use_ai_account_machine",
} as const satisfies Readonly<
  Record<Segment7AiHintCode, `errors.hint.${string}`>
>;

export const SEGMENT7_ERROR_EXIT_CATEGORIES = {
  WORK_GROUP_NOT_FOUND: "error",
  INVALID_WORK_GROUP_STATE: "error",
  PLAN_REVISION_CONFLICT: "error",
  SCOPE_FROZEN: "error",
  SCOPE_CHANGE_REQUEST_NOT_FOUND: "error",
  ROLE_INSTANCE_NOT_FOUND: "error",
  ROLE_CONCURRENCY_LIMIT_REACHED: "error",
  PROVIDER_CAPABILITY_MISSING: "usage",
  CROSS_PROVIDER_REQUIRED: "usage",
  ISOLATION_CHECK_FAILED: "auth",
  QUOTA_POOL_EXHAUSTED: "backend_unavailable",
  ROLE_QUESTION_NOT_FOUND: "error",
  ROLE_QUESTION_ALREADY_ANSWERED: "error",
  ROLE_REPORT_FORBIDDEN_FOR_ROLE: "auth",
  REPORT_ALREADY_SEALED: "error",
  LIAISON_NOTES_LIMIT_REACHED: "error",
  LIAISON_NOTE_NOT_FOUND: "error",
  PANEL_REVIEW_NOT_FOUND: "error",
  PANEL_REVIEW_ALREADY_TRIGGERED: "error",
  PANEL_DIVERGENCE_NOT_FOUND: "error",
  OWNER_MACHINE_FORBIDDEN_FOR_ROLE: "auth",
  OWNER_ACCOUNT_DEGRADED_REQUIRED: "auth",
} as const;
