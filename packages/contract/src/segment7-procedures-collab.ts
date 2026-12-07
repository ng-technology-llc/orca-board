import { z } from "zod";
import { defineProcedure } from "./procedure.ts";
import {
  QUESTION_ASK_ALLOWED_ROLES,
  SEGMENT7_BOUND_PROJECT_READ_ACCESS,
  SEGMENT7_BOUND_PROJECT_READ_SCOPE,
  SEGMENT7_OWNER_ONLY_ACCESS,
} from "./segment7-access.ts";
import {
  AnswerRoleQuestionInputSchema,
  AnswerRoleQuestionOutputSchema,
  AskRoleQuestionInputSchema,
  AskRoleQuestionOutputSchema,
  ListRoleQuestionsInputSchema,
  ListRoleQuestionsOutputSchema,
  ListRoleReportsInputSchema,
  ListRoleReportsOutputSchema,
  SubmitRoleReportInputSchema,
  SubmitRoleReportOutputSchema,
} from "./segment7-communications.ts";
import {
  INVALID_WORK_GROUP_STATE_ERROR,
  LIAISON_NOTES_LIMIT_REACHED_ERROR,
  LIAISON_NOTE_NOT_FOUND_ERROR,
  PANEL_DIVERGENCE_NOT_FOUND_ERROR,
  PANEL_REVIEW_NOT_FOUND_ERROR,
  ROLE_QUESTION_ALREADY_ANSWERED_ERROR,
  ROLE_QUESTION_NOT_FOUND_ERROR,
  ROLE_REPORT_FORBIDDEN_FOR_ROLE_ERROR,
  WORK_GROUP_NOT_FOUND_ERROR,
} from "./segment7-errors.ts";
import {
  DeleteLiaisonNoteInputSchema,
  DeleteLiaisonNoteOutputSchema,
  GetLiaisonDossierInputSchema,
  ProjectDossierSchema,
  UpsertLiaisonNoteInputSchema,
  UpsertLiaisonNoteOutputSchema,
} from "./segment7-liaison.ts";
import {
  DecidePanelDivergencesInputSchema,
  GetPanelReviewInputSchema,
  GetPanelReviewOutputSchema,
  PanelReviewSchema,
} from "./segment7-panel.ts";
import { ListQuotaInputSchema, ListQuotaOutputSchema } from "./segment7-quota.ts";
import { WorkGroupStateSchema } from "./segment7-workgroups.ts";
import { ROLE_KINDS } from "./vocabulary.ts";

const LIAISON_OR_OWNER_ACCESS = {
  auth: "bearer",
  allowedIdentities: ["owner", "role"],
  allowedRoles: ["liaison"],
} as const;

export const DecidePanelDivergencesOutputSchema = z.strictObject({
  panelReview: PanelReviewSchema,
  resultingWorkGroupState: WorkGroupStateSchema,
});
export type DecidePanelDivergencesOutput = z.infer<
  typeof DecidePanelDivergencesOutputSchema
>;

export const listRoleQuestionsProcedure = defineProcedure({
  method: "GET",
  path: "/role-questions",
  summary: "List questions raised by roles for the owner",
  description:
    "Returns pending and answered role questions bound to (projectId, workGroupId, issueNumber, askedByRole) rather than transient AI processes so restarted roles still receive answers (ADR 0010 & ADR 0020). Access scope: owner sees all; role sees only its bound projectId.",
  tags: ["role-questions"],
  access: SEGMENT7_BOUND_PROJECT_READ_ACCESS,
  scope: SEGMENT7_BOUND_PROJECT_READ_SCOPE,
  cli: { exposeToAiCli: true },
})
  .input(ListRoleQuestionsInputSchema)
  .output(ListRoleQuestionsOutputSchema);

export const askRoleQuestionProcedure = defineProcedure({
  method: "POST",
  path: "/role-questions",
  summary: "Raise a structured question for the owner via orca CLI",
  description:
    "Role-only CLI endpoint used instead of provider-specific ask tools so Claude Code and agy behave identically (ADR 0020). Restricted to liaison, planner, auditor, and diagnostician roles within their bound project/work group; workers must ask planner or liaison through issue comments.",
  tags: ["role-questions"],
  access: {
    auth: "bearer",
    allowedIdentities: ["role"],
    allowedRoles: [...QUESTION_ASK_ALLOWED_ROLES],
  },
  scope: { role: "bound_project" },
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
    "Returns structured reports submitted by roles for a work group (plan submissions, blind reviews, staged acceptance test manifests, worker completions, verification verdicts, audit findings, diagnoses, panel opinions, syntheses, and final deliveries). Access scope: owner sees all; role sees only its bound projectId.",
  tags: ["role-reports"],
  access: SEGMENT7_BOUND_PROJECT_READ_ACCESS,
  scope: SEGMENT7_BOUND_PROJECT_READ_SCOPE,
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
    "Role-only CLI endpoint for submitting structured milestone reports (plan, blind review, verifier pre-written test manifest, worker completion, verification, audit with rootCauseScope, diagnosis, panel review, panel synthesis, and final delivery). Backend enforces REPORT_KIND_ALLOWED_ROLES and work-group/project binding; mismatched roles receive 403 ROLE_REPORT_FORBIDDEN_FOR_ROLE.",
  tags: ["role-reports"],
  access: {
    auth: "bearer",
    allowedIdentities: ["role"],
    allowedRoles: [...ROLE_KINDS],
  },
  scope: { role: "bound_work_group" },
  cli: { exposeToAiCli: true },
})
  .errors({
    ...WORK_GROUP_NOT_FOUND_ERROR,
    ...INVALID_WORK_GROUP_STATE_ERROR,
    ...ROLE_REPORT_FORBIDDEN_FOR_ROLE_ERROR,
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
    "Owner-only endpoint returning normalized quota pool windows, active slot, limit notices, and fallback-blacklisted slots gathered via configured external quota commands (cswap / agy-swap) without exposing raw account emails or local paths (ADR 0020 & decisions #54). Role credentials are strictly forbidden.",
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
    "Returns the multi-model panel review triggered at most once when a 2nd audit fails with root cause on the plan or issue, including independent flagship opinions, consensus issue updates, and unresolved divergences for the owner (ADR 0020 & decisions #54). Access scope: owner sees all; role sees only its bound projectId.",
  tags: ["panel-reviews"],
  access: SEGMENT7_BOUND_PROJECT_READ_ACCESS,
  scope: SEGMENT7_BOUND_PROJECT_READ_SCOPE,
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
    "Owner-only endpoint to decide each unresolved divergence surfaced by the multi-model panel synthesizer so the work group can update the issue and resume (ADR 0020 & decisions #54). Role credentials are strictly forbidden.",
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
