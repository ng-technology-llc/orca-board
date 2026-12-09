import { z } from "zod";
import { defineProcedure } from "../api-definition/procedure.ts";
import {
  PANEL_REVIEW_GET_ALLOWED_ROLES,
  QUESTION_ASK_ALLOWED_ROLES,
  ROLE_REPORTS_LIST_ALLOWED_ROLES,
  SEGMENT7_BOUND_PROJECT_READ_SCOPE,
  SEGMENT7_OWNER_ONLY_ACCESS,
  SEGMENT7_WORK_GROUP_READ_ACCESS,
  SEGMENT7_WORK_GROUP_READ_SCOPE,
} from "./hub-access.ts";
import {
  AnswerRoleQuestionInputSchema,
  AnswerRoleQuestionOutputSchema,
  AskRoleQuestionInputSchema,
  AskRoleQuestionOutputSchema,
  ListRoleQuestionsInputSchema,
  ListRoleQuestionsOutputSchema,
  SubmitRoleReportInputSchema,
} from "../work-groups/role-communications.ts";
import {
  ListRoleReportsInputSchema,
  ListRoleReportsOutputSchema,
  SubmitRoleReportOutputSchema,
} from "../work-groups/role-report-records.ts";
import {
  INVALID_WORK_GROUP_STATE_ERROR,
  LIAISON_NOTES_LIMIT_REACHED_ERROR,
  LIAISON_NOTE_NOT_FOUND_ERROR,
  PANEL_DIVERGENCE_NOT_FOUND_ERROR,
  PANEL_REVIEW_ALREADY_TRIGGERED_ERROR,
  PANEL_REVIEW_NOT_FOUND_ERROR,
  REPORT_ALREADY_SEALED_ERROR,
  ROLE_QUESTION_ALREADY_ANSWERED_ERROR,
  ROLE_QUESTION_NOT_FOUND_ERROR,
  ROLE_REPORT_FORBIDDEN_FOR_ROLE_ERROR,
  SCOPE_FROZEN_ERROR,
  WORK_GROUP_NOT_FOUND_ERROR,
} from "./hub-errors.ts";
import {
  DeleteLiaisonNoteInputSchema,
  DeleteLiaisonNoteOutputSchema,
  GetLiaisonDossierInputSchema,
  ProjectDossierSchema,
  UpsertLiaisonNoteInputSchema,
  UpsertLiaisonNoteOutputSchema,
} from "../work-groups/liaison-dossier.ts";
import {
  DecidePanelDivergencesInputSchema,
  GetPanelReviewInputSchema,
  GetPanelReviewOutputSchema,
  PanelReviewSchema,
} from "../work-groups/panel-reviews.ts";
import { ListQuotaInputSchema, ListQuotaOutputSchema } from "../roles/quota.ts";
import { WorkGroupStateSchema } from "../work-groups/work-groups.ts";
import { ROLE_KINDS } from "../shared/vocabulary.ts";

const LIAISON_OR_OWNER_ACCESS = {
  auth: "bearer",
  allowedIdentities: ["owner", "role"],
  allowedRoles: ["liaison"],
} as const;

export const DecidePanelDivergencesOutputSchema = z
  .strictObject({
    panelReview: PanelReviewSchema,
    resultingWorkGroupState: WorkGroupStateSchema,
  })
  .superRefine((output, ctx) => {
    if (
      output.panelReview.status !== "resolved" ||
      output.panelReview.resolvedAt === null
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["panelReview", "status"],
        message: "decided panel review output must have status=resolved and non-null resolvedAt",
      });
    }
    for (let i = 0; i < output.panelReview.divergences.length; i += 1) {
      const div = output.panelReview.divergences[i];
      if (div !== undefined && div.resolution === null) {
        ctx.addIssue({
          code: "custom",
          path: ["panelReview", "divergences", i, "resolution"],
          message: "every panel divergence must carry a resolution after owner decision",
        });
      }
    }
  });
export type DecidePanelDivergencesOutput = z.infer<
  typeof DecidePanelDivergencesOutputSchema
>;

export const listRoleQuestionsProcedure = defineProcedure({
  method: "GET",
  path: "/role-questions",
  summary: "List questions raised by roles for the owner",
  description:
    "Returns pending and answered role questions bound to (projectId, workGroupId, issueNumber, askedByRole) rather than transient AI processes so restarted roles still receive answers (ADR 0010 & ADR 0020). Access scope: owner sees all; liaison sees its bound project; work-group roles see ONLY their bound workGroupId.",
  tags: ["role-questions"],
  access: SEGMENT7_WORK_GROUP_READ_ACCESS,
  scope: SEGMENT7_WORK_GROUP_READ_SCOPE,
  cli: { exposeToAiCli: true },
})
  .input(ListRoleQuestionsInputSchema)
  .output(ListRoleQuestionsOutputSchema);

export const askRoleQuestionProcedure = defineProcedure({
  method: "POST",
  path: "/role-questions",
  summary: "Raise a structured question for the owner via orca CLI",
  description:
    "Role-only CLI endpoint used instead of provider-specific ask tools so Claude Code and agy behave identically (ADR 0020). Restricted to liaison (bound project) and planner, auditor, diagnostician strictly within their bound workGroupId and issueNumber (preventing cross-group question injection).",
  tags: ["role-questions"],
  access: {
    auth: "bearer",
    allowedIdentities: ["role"],
    allowedRoles: [...QUESTION_ASK_ALLOWED_ROLES],
  },
  scope: { role: "bound_work_group" },
  cli: { exposeToAiCli: true },
})
  .errors(WORK_GROUP_NOT_FOUND_ERROR)
  .input(AskRoleQuestionInputSchema)
  .output(AskRoleQuestionOutputSchema);

export const answerRoleQuestionProcedure = defineProcedure({
  method: "POST",
  path: "/role-questions/{questionId}/answer",
  summary: "Answer a pending role question",
  description:
    "Owner-only endpoint that records the owner's answer for a pending role question and delivers it to the bound role/issue via the hub even if the original AI process restarted (ADR 0010). Role credentials are strictly forbidden.",
  tags: ["role-questions"],
  access: SEGMENT7_OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
})
  .errors({
    ...ROLE_QUESTION_NOT_FOUND_ERROR,
    ...ROLE_QUESTION_ALREADY_ANSWERED_ERROR,
  })
  .input(AnswerRoleQuestionInputSchema)
  .output(AnswerRoleQuestionOutputSchema);

export const listRoleReportsProcedure = defineProcedure({
  method: "GET",
  path: "/work-groups/{workGroupId}/reports",
  summary: "List structured reports submitted for a work group",
  description:
    "Returns structured reports submitted by roles for a work group. Strictly excludes verifier (ADR 0009: judge from issue and evidence without prior debate bias), panel_reviewer (ADR 0020: independent panel opinions hidden from peers), and worker. Scoped to bound_work_group (liaison sees its bound project).",
  tags: ["role-reports"],
  access: {
    auth: "bearer",
    allowedIdentities: ["owner", "role"],
    allowedRoles: [...ROLE_REPORTS_LIST_ALLOWED_ROLES],
  },
  scope: SEGMENT7_WORK_GROUP_READ_SCOPE,
  cli: { exposeToAiCli: true },
})
  .errors(WORK_GROUP_NOT_FOUND_ERROR)
  .input(ListRoleReportsInputSchema)
  .output(ListRoleReportsOutputSchema);

export const submitRoleReportProcedure = defineProcedure({
  method: "POST",
  path: "/role-reports",
  summary: "Submit a structured role report via orca CLI",
  description:
    "Role-only CLI endpoint for 11 structured milestone reports bound strictly by bound_issue (work-group roles must match projectId, workGroupId, and issueNumber; liaison matches projectId). Enforces REPORT_KIND_ALLOWED_ROLES (403 ROLE_REPORT_FORBIDDEN_FOR_ROLE), blocks plan_submitted after scope freeze (409 SCOPE_FROZEN), blocks overwriting sealed manifests/panel opinions (409 REPORT_ALREADY_SEALED), enforces max-once panel review (409 PANEL_REVIEW_ALREADY_TRIGGERED), and derives panel member provider/model solely from the authenticated roleInstanceId.",
  tags: ["role-reports"],
  access: {
    auth: "bearer",
    allowedIdentities: ["role"],
    allowedRoles: [...ROLE_KINDS],
  },
  scope: { role: "bound_issue" },
  cli: { exposeToAiCli: true },
})
  .errors({
    ...WORK_GROUP_NOT_FOUND_ERROR,
    ...INVALID_WORK_GROUP_STATE_ERROR,
    ...ROLE_REPORT_FORBIDDEN_FOR_ROLE_ERROR,
    ...SCOPE_FROZEN_ERROR,
    ...REPORT_ALREADY_SEALED_ERROR,
    ...PANEL_REVIEW_ALREADY_TRIGGERED_ERROR,
  })
  .input(SubmitRoleReportInputSchema)
  .output(SubmitRoleReportOutputSchema);

export const getLiaisonDossierProcedure = defineProcedure({
  method: "GET",
  path: "/projects/{projectId}/liaison/dossier",
  summary: "Read the two-layer project dossier for liaison rotation",
  description:
    "Returns the two-layer dossier handed to a rotated liaison: code-synthesized liveState (active work groups, pending questions, open issues) plus up to 10 liaison stance/guideline notes (ADR 0020). Restricted to owner and the project's bound liaison role.",
  tags: ["liaison"],
  access: LIAISON_OR_OWNER_ACCESS,
  scope: SEGMENT7_BOUND_PROJECT_READ_SCOPE,
  cli: { exposeToAiCli: true },
})
  .input(GetLiaisonDossierInputSchema)
  .output(ProjectDossierSchema);

export const upsertLiaisonNoteProcedure = defineProcedure({
  method: "POST",
  path: "/projects/{projectId}/liaison/notes",
  summary: "Create, update, or atomically replace a project liaison note",
  description:
    "Records a concise project stance/guideline note for liaison continuity across conversation rotations (hard cap of 10 notes per project; exceeding cap without replaceNoteId returns 409 LIAISON_NOTES_LIMIT_REACHED). Restricted to owner and the project's bound liaison role.",
  tags: ["liaison"],
  access: LIAISON_OR_OWNER_ACCESS,
  scope: SEGMENT7_BOUND_PROJECT_READ_SCOPE,
  cli: { exposeToAiCli: true },
})
  .errors({
    ...LIAISON_NOTES_LIMIT_REACHED_ERROR,
    ...LIAISON_NOTE_NOT_FOUND_ERROR,
  })
  .input(UpsertLiaisonNoteInputSchema)
  .output(UpsertLiaisonNoteOutputSchema);

export const deleteLiaisonNoteProcedure = defineProcedure({
  method: "DELETE",
  path: "/projects/{projectId}/liaison/notes/{noteId}",
  summary: "Delete a project liaison note",
  description:
    "Removes an outdated liaison stance/guideline note from the project's dossier. Restricted to owner and the project's bound liaison role.",
  tags: ["liaison"],
  access: LIAISON_OR_OWNER_ACCESS,
  scope: SEGMENT7_BOUND_PROJECT_READ_SCOPE,
  cli: { exposeToAiCli: true },
})
  .errors(LIAISON_NOTE_NOT_FOUND_ERROR)
  .input(DeleteLiaisonNoteInputSchema)
  .output(DeleteLiaisonNoteOutputSchema);

export const listQuotaProcedure = defineProcedure({
  method: "GET",
  path: "/quota",
  summary: "Query normalized account-pool quota status across AI providers",
  description:
    "Owner-only endpoint returning normalized quota pool windows, active slot, enumerated limit reason codes, enumerated probe error codes, and fallback-blacklisted slots without exposing raw CLI stderr, account emails, tokens, or local paths (ADR 0012, ADR 0018, ADR 0020). Role credentials are strictly forbidden.",
  tags: ["quota"],
  access: SEGMENT7_OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
})
  .input(ListQuotaInputSchema)
  .output(ListQuotaOutputSchema);

export const getPanelReviewProcedure = defineProcedure({
  method: "GET",
  path: "/work-groups/{workGroupId}/panel-review",
  summary: "Read multi-model panel review consensus and divergences",
  description:
    "Returns the multi-model panel review triggered at most once when a 2nd audit fails with root cause on the plan or issue. Strictly excludes panel_reviewer (independent reviews must remain mutually hidden), worker, verifier, and plan_reviewer; scoped to bound_work_group (liaison sees its bound project).",
  tags: ["panel-reviews"],
  access: {
    auth: "bearer",
    allowedIdentities: ["owner", "role"],
    allowedRoles: [...PANEL_REVIEW_GET_ALLOWED_ROLES],
  },
  scope: SEGMENT7_WORK_GROUP_READ_SCOPE,
  cli: { exposeToAiCli: true },
})
  .errors(WORK_GROUP_NOT_FOUND_ERROR)
  .input(GetPanelReviewInputSchema)
  .output(GetPanelReviewOutputSchema);

export const decidePanelDivergencesProcedure = defineProcedure({
  method: "POST",
  path: "/work-groups/{workGroupId}/panel-review/{panelReviewId}/decisions",
  summary: "Record owner decisions on multi-model panel review divergences",
  description:
    "Owner-only endpoint to decide every unresolved divergence surfaced by the multi-model panel synthesizer so the work group resolves the panel review, updates the issue, and resumes (ADR 0020 & decisions #54). Role credentials are strictly forbidden.",
  tags: ["panel-reviews"],
  access: SEGMENT7_OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
})
  .errors({
    ...WORK_GROUP_NOT_FOUND_ERROR,
    ...PANEL_REVIEW_NOT_FOUND_ERROR,
    ...PANEL_DIVERGENCE_NOT_FOUND_ERROR,
    ...INVALID_WORK_GROUP_STATE_ERROR,
  })
  .input(DecidePanelDivergencesInputSchema)
  .output(DecidePanelDivergencesOutputSchema);
