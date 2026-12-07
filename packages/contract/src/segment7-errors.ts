import type { ErrorMap } from "@orpc/contract";
import { z } from "zod";
import {
  MachineCodeSchema,
  ProjectIdSchema,
  WorkGroupIdSchema,
} from "./identifiers.ts";
import type { Segment7AiHintCode } from "./segment7-errors-catalog.ts";
import {
  CapabilityNameSchema,
  DivergenceIdSchema,
  LiaisonNoteIdSchema,
  PanelReviewIdSchema,
  PositiveRevisionSchema,
  RoleInstanceIdSchema,
  RoleQuestionIdSchema,
  ScopeChangeRequestIdSchema,
} from "./segment7-identifiers.ts";
import { AgentProviderSchema, RoleKindSchema } from "./vocabulary.ts";

type Segment7ErrorHint = Segment7AiHintCode | "retry_with_backoff";

function makeErrorData<
  P extends z.ZodRawShape,
  R extends boolean,
  H extends Segment7ErrorHint,
>(paramsShape: P, retryable: R, aiHint: H) {
  return z.strictObject({
    params: z.strictObject(paramsShape),
    retryable: z.literal(retryable),
    aiHint: z.literal(aiHint),
  });
}

export const WorkGroupNotFoundErrorDataSchema = makeErrorData(
  { workGroupId: WorkGroupIdSchema },
  false,
  "verify_work_group_id",
);
export const WORK_GROUP_NOT_FOUND_ERROR = {
  WORK_GROUP_NOT_FOUND: {
    status: 404,
    message: "WORK_GROUP_NOT_FOUND",
    data: WorkGroupNotFoundErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const InvalidWorkGroupStateErrorDataSchema = makeErrorData(
  {
    workGroupId: WorkGroupIdSchema,
    currentState: z.string().min(1).max(64),
    expectedState: z.string().min(1).max(64).optional(),
  },
  false,
  "check_work_group_state",
);
export const INVALID_WORK_GROUP_STATE_ERROR = {
  INVALID_WORK_GROUP_STATE: {
    status: 409,
    message: "INVALID_WORK_GROUP_STATE",
    data: InvalidWorkGroupStateErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const PlanRevisionConflictErrorDataSchema = makeErrorData(
  {
    workGroupId: WorkGroupIdSchema,
    expectedRevision: PositiveRevisionSchema,
    currentRevision: PositiveRevisionSchema,
  },
  false,
  "refresh_work_group",
);
export const PLAN_REVISION_CONFLICT_ERROR = {
  PLAN_REVISION_CONFLICT: {
    status: 409,
    message: "PLAN_REVISION_CONFLICT",
    data: PlanRevisionConflictErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const ScopeFrozenErrorDataSchema = makeErrorData(
  {
    workGroupId: WorkGroupIdSchema,
    scopeRevision: PositiveRevisionSchema,
  },
  false,
  "request_scope_change",
);
export const SCOPE_FROZEN_ERROR = {
  SCOPE_FROZEN: {
    status: 409,
    message: "SCOPE_FROZEN",
    data: ScopeFrozenErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const ScopeChangeRequestNotFoundErrorDataSchema = makeErrorData(
  {
    workGroupId: WorkGroupIdSchema,
    requestId: ScopeChangeRequestIdSchema,
  },
  false,
  "refresh_work_group",
);
export const SCOPE_CHANGE_REQUEST_NOT_FOUND_ERROR = {
  SCOPE_CHANGE_REQUEST_NOT_FOUND: {
    status: 404,
    message: "SCOPE_CHANGE_REQUEST_NOT_FOUND",
    data: ScopeChangeRequestNotFoundErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const RoleInstanceNotFoundErrorDataSchema = makeErrorData(
  { roleInstanceId: RoleInstanceIdSchema },
  false,
  "verify_role_instance_id",
);
export const ROLE_INSTANCE_NOT_FOUND_ERROR = {
  ROLE_INSTANCE_NOT_FOUND: {
    status: 404,
    message: "ROLE_INSTANCE_NOT_FOUND",
    data: RoleInstanceNotFoundErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const RoleConcurrencyLimitReachedErrorDataSchema = makeErrorData(
  { role: RoleKindSchema, limit: z.number().int().min(1) },
  true,
  "wait_for_role_slot",
);
export const ROLE_CONCURRENCY_LIMIT_REACHED_ERROR = {
  ROLE_CONCURRENCY_LIMIT_REACHED: {
    status: 409,
    message: "ROLE_CONCURRENCY_LIMIT_REACHED",
    data: RoleConcurrencyLimitReachedErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const ProviderCapabilityMissingErrorDataSchema = makeErrorData(
  {
    provider: AgentProviderSchema,
    role: RoleKindSchema,
    missingCapability: CapabilityNameSchema,
  },
  false,
  "check_provider_capabilities",
);
export const PROVIDER_CAPABILITY_MISSING_ERROR = {
  PROVIDER_CAPABILITY_MISSING: {
    status: 422,
    message: "PROVIDER_CAPABILITY_MISSING",
    data: ProviderCapabilityMissingErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const CrossProviderRequiredErrorDataSchema = makeErrorData(
  { role: RoleKindSchema, conflictingProvider: AgentProviderSchema },
  false,
  "check_model_table",
);
export const CROSS_PROVIDER_REQUIRED_ERROR = {
  CROSS_PROVIDER_REQUIRED: {
    status: 409,
    message: "CROSS_PROVIDER_REQUIRED",
    data: CrossProviderRequiredErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const IsolationCheckFailedErrorDataSchema = makeErrorData(
  { machineCode: MachineCodeSchema, checkName: CapabilityNameSchema },
  false,
  "resolve_isolation_check",
);
export const ISOLATION_CHECK_FAILED_ERROR = {
  ISOLATION_CHECK_FAILED: {
    status: 412,
    message: "ISOLATION_CHECK_FAILED",
    data: IsolationCheckFailedErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const QuotaPoolExhaustedErrorDataSchema = makeErrorData(
  { provider: AgentProviderSchema },
  true,
  "retry_with_backoff",
);
export const QUOTA_POOL_EXHAUSTED_ERROR = {
  QUOTA_POOL_EXHAUSTED: {
    status: 503,
    message: "QUOTA_POOL_EXHAUSTED",
    data: QuotaPoolExhaustedErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const RoleQuestionNotFoundErrorDataSchema = makeErrorData(
  { questionId: RoleQuestionIdSchema },
  false,
  "verify_role_question_id",
);
export const ROLE_QUESTION_NOT_FOUND_ERROR = {
  ROLE_QUESTION_NOT_FOUND: {
    status: 404,
    message: "ROLE_QUESTION_NOT_FOUND",
    data: RoleQuestionNotFoundErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const RoleQuestionAlreadyAnsweredErrorDataSchema = makeErrorData(
  { questionId: RoleQuestionIdSchema },
  false,
  "refresh_role_questions",
);
export const ROLE_QUESTION_ALREADY_ANSWERED_ERROR = {
  ROLE_QUESTION_ALREADY_ANSWERED: {
    status: 409,
    message: "ROLE_QUESTION_ALREADY_ANSWERED",
    data: RoleQuestionAlreadyAnsweredErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const RoleReportForbiddenForRoleErrorDataSchema = makeErrorData(
  { role: RoleKindSchema, reportKind: z.string().min(1).max(64) },
  false,
  "use_allowed_report_kind",
);
export const ROLE_REPORT_FORBIDDEN_FOR_ROLE_ERROR = {
  ROLE_REPORT_FORBIDDEN_FOR_ROLE: {
    status: 403,
    message: "ROLE_REPORT_FORBIDDEN_FOR_ROLE",
    data: RoleReportForbiddenForRoleErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const LiaisonNotesLimitReachedErrorDataSchema = makeErrorData(
  { projectId: ProjectIdSchema, maxNotes: z.number().int().min(1) },
  false,
  "consolidate_liaison_notes",
);
export const LIAISON_NOTES_LIMIT_REACHED_ERROR = {
  LIAISON_NOTES_LIMIT_REACHED: {
    status: 409,
    message: "LIAISON_NOTES_LIMIT_REACHED",
    data: LiaisonNotesLimitReachedErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const LiaisonNoteNotFoundErrorDataSchema = makeErrorData(
  { projectId: ProjectIdSchema, noteId: LiaisonNoteIdSchema },
  false,
  "refresh_liaison_dossier",
);
export const LIAISON_NOTE_NOT_FOUND_ERROR = {
  LIAISON_NOTE_NOT_FOUND: {
    status: 404,
    message: "LIAISON_NOTE_NOT_FOUND",
    data: LiaisonNoteNotFoundErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const PanelReviewNotFoundErrorDataSchema = makeErrorData(
  {
    workGroupId: WorkGroupIdSchema,
    panelReviewId: PanelReviewIdSchema.optional(),
  },
  false,
  "refresh_work_group",
);
export const PANEL_REVIEW_NOT_FOUND_ERROR = {
  PANEL_REVIEW_NOT_FOUND: {
    status: 404,
    message: "PANEL_REVIEW_NOT_FOUND",
    data: PanelReviewNotFoundErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const PanelDivergenceNotFoundErrorDataSchema = makeErrorData(
  { panelReviewId: PanelReviewIdSchema, divergenceId: DivergenceIdSchema },
  false,
  "refresh_work_group",
);
export const PANEL_DIVERGENCE_NOT_FOUND_ERROR = {
  PANEL_DIVERGENCE_NOT_FOUND: {
    status: 404,
    message: "PANEL_DIVERGENCE_NOT_FOUND",
    data: PanelDivergenceNotFoundErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const OwnerMachineForbiddenForRoleErrorDataSchema = makeErrorData(
  { machineCode: MachineCodeSchema },
  false,
  "use_ai_account_machine",
);
export const OWNER_MACHINE_FORBIDDEN_FOR_ROLE_ERROR = {
  OWNER_MACHINE_FORBIDDEN_FOR_ROLE: {
    status: 403,
    message: "OWNER_MACHINE_FORBIDDEN_FOR_ROLE",
    data: OwnerMachineForbiddenForRoleErrorDataSchema,
  },
} as const satisfies ErrorMap;
