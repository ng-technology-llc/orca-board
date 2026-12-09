import type { ErrorMap } from "@orpc/contract";
import { z } from "zod";
import {
  MachineCodeSchema,
  ProjectIdSchema,
  WorkGroupIdSchema,
} from "../shared/identifiers.ts";
import type { Segment7AiHintCode } from "./hub-error-catalog.ts";
import {
  DivergenceIdSchema,
  IssueNumberSchema,
  LiaisonNoteIdSchema,
  PanelReviewIdSchema,
  RoleQuestionIdSchema,
} from "../shared/collaboration-identifiers.ts";
import { RoleKindSchema } from "../shared/vocabulary.ts";

export type Segment7ErrorHint = Segment7AiHintCode | "retry_with_backoff";

export function makeSegment7ErrorData<
  P extends z.ZodRawShape,
  R extends boolean,
  H extends Segment7ErrorHint,
>(
  paramsShape: P,
  retryable: R,
  aiHint: H,
): z.ZodObject<{
  params: z.ZodObject<P, z.core.$strict>;
  retryable: z.ZodLiteral<R>;
  aiHint: z.ZodLiteral<H>;
}, z.core.$strict> {
  return z.strictObject({
    params: z.strictObject(paramsShape),
    retryable: z.literal(retryable),
    aiHint: z.literal(aiHint),
  });
}

export const RoleQuestionNotFoundErrorDataSchema = makeSegment7ErrorData(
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

export const RoleQuestionAlreadyAnsweredErrorDataSchema = makeSegment7ErrorData(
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

export const RoleReportForbiddenForRoleErrorDataSchema = makeSegment7ErrorData(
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

export const ReportAlreadySealedErrorDataSchema = makeSegment7ErrorData(
  {
    workGroupId: WorkGroupIdSchema,
    issueNumber: IssueNumberSchema,
    reportKind: z.string().min(1).max(64),
  },
  false,
  "check_work_group_state",
);
export const REPORT_ALREADY_SEALED_ERROR = {
  REPORT_ALREADY_SEALED: {
    status: 409,
    message: "REPORT_ALREADY_SEALED",
    data: ReportAlreadySealedErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const LiaisonNotesLimitReachedErrorDataSchema = makeSegment7ErrorData(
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

export const LiaisonNoteNotFoundErrorDataSchema = makeSegment7ErrorData(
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

export const PanelReviewNotFoundErrorDataSchema = makeSegment7ErrorData(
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

export const PanelReviewAlreadyTriggeredErrorDataSchema = makeSegment7ErrorData(
  {
    workGroupId: WorkGroupIdSchema,
    issueNumber: IssueNumberSchema,
  },
  false,
  "check_work_group_state",
);
export const PANEL_REVIEW_ALREADY_TRIGGERED_ERROR = {
  PANEL_REVIEW_ALREADY_TRIGGERED: {
    status: 409,
    message: "PANEL_REVIEW_ALREADY_TRIGGERED",
    data: PanelReviewAlreadyTriggeredErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const PanelDivergenceNotFoundErrorDataSchema = makeSegment7ErrorData(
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

export const OwnerMachineForbiddenForRoleErrorDataSchema = makeSegment7ErrorData(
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

export const OwnerAccountDegradedRequiredErrorDataSchema = makeSegment7ErrorData(
  { machineCode: MachineCodeSchema },
  false,
  "resolve_isolation_check",
);
export const OWNER_ACCOUNT_DEGRADED_REQUIRED_ERROR = {
  OWNER_ACCOUNT_DEGRADED_REQUIRED: {
    status: 412,
    message: "OWNER_ACCOUNT_DEGRADED_REQUIRED",
    data: OwnerAccountDegradedRequiredErrorDataSchema,
  },
} as const satisfies ErrorMap;
