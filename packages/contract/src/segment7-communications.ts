import { z } from "zod";
import {
  IsoTimestampSchema,
  ProjectIdSchema,
  WorkGroupIdSchema,
} from "./identifiers.ts";
import {
  GitBlobOidSchema,
  GitCommitShaSchema,
  IssueNumberSchema,
  ModelNameSchema,
  PanelReviewIdSchema,
  PositiveRevisionSchema,
  RoleQuestionIdSchema,
  RoleReportIdSchema,
  SafeBodyTextSchema,
  SafeHttpsUrlSchema,
  SafeOptionIdSchema,
  SafeShortTextSchema,
  SafeSummaryTextSchema,
  SanitizedRepoRelativePathSchema,
  ScopePatternSchema,
  Sha256HexSchema,
} from "./segment7-identifiers.ts";
import {
  PanelConsensusItemSchema,
  PanelDivergenceItemSchema,
} from "./segment7-panel.ts";
import {
  PlanScenarioSchema,
  PlanSubTaskSpecSchema,
  WorkGroupStateSchema,
} from "./segment7-workgroups.ts";
import { AgentProviderSchema, RoleKindSchema } from "./vocabulary.ts";

export const ROLE_QUESTION_STATUSES = [
  "pending",
  "answered",
  "withdrawn",
] as const;
export const RoleQuestionStatusSchema = z.enum(ROLE_QUESTION_STATUSES);
export type RoleQuestionStatus = z.infer<typeof RoleQuestionStatusSchema>;

export const RoleQuestionOptionSchema = z.strictObject({
  optionId: SafeOptionIdSchema,
  label: SafeShortTextSchema,
  rationale: SafeSummaryTextSchema,
  recommended: z.boolean(),
});
export type RoleQuestionOption = z.infer<typeof RoleQuestionOptionSchema>;

export const RoleQuestionAnswerSchema = z.strictObject({
  selectedOptionId: SafeOptionIdSchema.nullable(),
  text: SafeBodyTextSchema,
  answeredAt: IsoTimestampSchema,
});
export type RoleQuestionAnswer = z.infer<typeof RoleQuestionAnswerSchema>;

/**
 * Questions asked by roles via `orca` CLI commands (ADR 0010 & ADR 0020).
 * Bound to `(projectId, workGroupId, issueNumber, askedByRole)` rather than a
 * transient process so answers still reach restarted or rotated roles.
 */
export const RoleQuestionSchema = z.strictObject({
  questionId: RoleQuestionIdSchema,
  questionNumber: z.number().int().min(1),
  projectId: ProjectIdSchema,
  workGroupId: WorkGroupIdSchema.nullable(),
  issueNumber: IssueNumberSchema.nullable(),
  askedByRole: RoleKindSchema,
  routedByLiaison: z.boolean(),
  summary: SafeShortTextSchema,
  details: SafeBodyTextSchema,
  options: z.array(RoleQuestionOptionSchema).max(10),
  status: RoleQuestionStatusSchema,
  answer: RoleQuestionAnswerSchema.nullable(),
  askedAt: IsoTimestampSchema,
});
export type RoleQuestion = z.infer<typeof RoleQuestionSchema>;

export const ListRoleQuestionsInputSchema = z.strictObject({
  projectId: ProjectIdSchema.optional(),
  workGroupId: WorkGroupIdSchema.optional(),
  status: RoleQuestionStatusSchema.optional(),
});
export type ListRoleQuestionsInput = z.infer<
  typeof ListRoleQuestionsInputSchema
>;

export const ListRoleQuestionsOutputSchema = z.strictObject({
  serverTime: IsoTimestampSchema,
  questions: z.array(RoleQuestionSchema),
});
export type ListRoleQuestionsOutput = z.infer<
  typeof ListRoleQuestionsOutputSchema
>;

export const AskRoleQuestionInputSchema = z.strictObject({
  projectId: ProjectIdSchema,
  workGroupId: WorkGroupIdSchema.nullable(),
  issueNumber: IssueNumberSchema.nullable(),
  summary: SafeShortTextSchema,
  details: SafeBodyTextSchema,
  options: z.array(RoleQuestionOptionSchema).max(10).optional(),
});
export type AskRoleQuestionInput = z.infer<typeof AskRoleQuestionInputSchema>;

export const AskRoleQuestionOutputSchema = z.strictObject({
  question: RoleQuestionSchema,
});
export type AskRoleQuestionOutput = z.infer<typeof AskRoleQuestionOutputSchema>;

export const AnswerRoleQuestionInputSchema = z.strictObject({
  questionId: RoleQuestionIdSchema,
  selectedOptionId: SafeOptionIdSchema.nullable().optional(),
  text: SafeBodyTextSchema,
});
export type AnswerRoleQuestionInput = z.infer<
  typeof AnswerRoleQuestionInputSchema
>;

export const AnswerRoleQuestionOutputSchema = z.strictObject({
  question: RoleQuestionSchema,
});
export type AnswerRoleQuestionOutput = z.infer<
  typeof AnswerRoleQuestionOutputSchema
>;

export const AcceptanceTestFileManifestSchema = z.strictObject({
  path: SanitizedRepoRelativePathSchema,
  blobOid: GitBlobOidSchema,
  sha256: Sha256HexSchema,
  mode: z.literal("100644"),
});
export type AcceptanceTestFileManifest = z.infer<
  typeof AcceptanceTestFileManifestSchema
>;

export const DeliveryEvidenceSchema = z.strictObject({
  kind: z.enum(["screenshot_ref", "recording_ref", "pr_url", "summary"]),
  label: SafeShortTextSchema,
  url: SafeHttpsUrlSchema.nullable(),
  note: SafeSummaryTextSchema.nullable(),
});
export type DeliveryEvidence = z.infer<typeof DeliveryEvidenceSchema>;

export const AUDIT_ROOT_CAUSE_SCOPES = [
  "none",
  "code",
  "plan_or_issue",
] as const;
export const AuditRootCauseScopeSchema = z.enum(AUDIT_ROOT_CAUSE_SCOPES);
export type AuditRootCauseScope = z.infer<typeof AuditRootCauseScopeSchema>;

const ReportBaseFields = {
  workGroupId: WorkGroupIdSchema,
  issueNumber: IssueNumberSchema,
} as const;

const PlanSubmittedReportSchema = z.strictObject({
  ...ReportBaseFields,
  kind: z.literal("plan_submitted"),
  plainSummary: SafeBodyTextSchema,
  scenarios: z.array(PlanScenarioSchema).min(1).max(20),
  plannedScope: z.array(ScopePatternSchema).min(1).max(200),
  subTasks: z.array(PlanSubTaskSpecSchema).min(1).max(100),
});

const BlindReviewCompletedReportSchema = z.strictObject({
  ...ReportBaseFields,
  kind: z.literal("blind_review_completed"),
  planRevision: PositiveRevisionSchema,
  verdict: z.enum(["passed", "changes_requested"]),
  findings: SafeBodyTextSchema,
});

const AcceptanceTestsStagedReportSchema = z.strictObject({
  ...ReportBaseFields,
  kind: z.literal("acceptance_tests_staged"),
  commitSha: GitCommitShaSchema,
  testFiles: z.array(AcceptanceTestFileManifestSchema).min(1).max(100),
});

const WorkerCompletedReportSchema = z.strictObject({
  ...ReportBaseFields,
  kind: z.literal("worker_completed"),
  prNumber: z.number().int().min(1),
  commitSha: GitCommitShaSchema,
  changedPaths: z.array(SanitizedRepoRelativePathSchema).min(1).max(500),
  summary: SafeBodyTextSchema,
});

const VerificationCompletedReportSchema = z.strictObject({
  ...ReportBaseFields,
  kind: z.literal("verification_completed"),
  commitSha: GitCommitShaSchema,
  verdict: z.enum(["passed", "rejected"]),
  feedback: SafeBodyTextSchema,
});

const AuditCompletedReportSchema = z
  .strictObject({
    ...ReportBaseFields,
    kind: z.literal("audit_completed"),
    auditRound: z.number().int().min(1).max(10),
    verdict: z.enum(["passed", "failed"]),
    rootCauseScope: AuditRootCauseScopeSchema,
    findings: SafeBodyTextSchema,
  })
  .superRefine((report, ctx) => {
    if (report.verdict === "passed" && report.rootCauseScope !== "none") {
      ctx.addIssue({
        code: "custom",
        path: ["rootCauseScope"],
        message: "rootCauseScope must be none when audit verdict is passed",
      });
    }
    if (report.verdict === "failed" && report.rootCauseScope === "none") {
      ctx.addIssue({
        code: "custom",
        path: ["rootCauseScope"],
        message: "failed audit must tag rootCauseScope as code or plan_or_issue",
      });
    }
  });

const DiagnosisCompletedReportSchema = z.strictObject({
  ...ReportBaseFields,
  kind: z.literal("diagnosis_completed"),
  rootCause: SafeShortTextSchema,
  recommendedAction: z.enum(["retry_worker", "revise_plan", "escalate_owner"]),
  details: SafeBodyTextSchema,
});

const PanelReviewSubmittedReportSchema = z.strictObject({
  ...ReportBaseFields,
  kind: z.literal("panel_review_submitted"),
  panelReviewId: PanelReviewIdSchema,
  provider: AgentProviderSchema,
  model: ModelNameSchema,
  recommendedIssueChanges: z.array(SafeSummaryTextSchema).max(30),
  findings: SafeBodyTextSchema,
});

const PanelSynthesisSubmittedReportSchema = z.strictObject({
  ...ReportBaseFields,
  kind: z.literal("panel_synthesis_submitted"),
  panelReviewId: PanelReviewIdSchema,
  consensusItems: z.array(PanelConsensusItemSchema).max(50),
  divergences: z.array(PanelDivergenceItemSchema).max(20),
});

const FinalDeliveryReportedSchema = z.strictObject({
  ...ReportBaseFields,
  kind: z.literal("final_delivery_reported"),
  summary: SafeBodyTextSchema,
  evidence: z.array(DeliveryEvidenceSchema).min(1).max(20),
});

export const ROLE_REPORT_KINDS = [
  "plan_submitted",
  "blind_review_completed",
  "acceptance_tests_staged",
  "worker_completed",
  "verification_completed",
  "audit_completed",
  "diagnosis_completed",
  "panel_review_submitted",
  "panel_synthesis_submitted",
  "final_delivery_reported",
] as const;
export const RoleReportKindSchema = z.enum(ROLE_REPORT_KINDS);
export type RoleReportKind = z.infer<typeof RoleReportKindSchema>;

export const SubmitRoleReportInputSchema = z.discriminatedUnion("kind", [
  PlanSubmittedReportSchema,
  BlindReviewCompletedReportSchema,
  AcceptanceTestsStagedReportSchema,
  WorkerCompletedReportSchema,
  VerificationCompletedReportSchema,
  AuditCompletedReportSchema,
  DiagnosisCompletedReportSchema,
  PanelReviewSubmittedReportSchema,
  PanelSynthesisSubmittedReportSchema,
  FinalDeliveryReportedSchema,
]);
export type SubmitRoleReportInput = z.infer<typeof SubmitRoleReportInputSchema>;

export const RoleReportRecordSchema = z.strictObject({
  reportId: RoleReportIdSchema,
  submittedByRole: RoleKindSchema,
  recordedAt: IsoTimestampSchema,
  payload: SubmitRoleReportInputSchema,
});
export type RoleReportRecord = z.infer<typeof RoleReportRecordSchema>;

export const SubmitRoleReportOutputSchema = z.strictObject({
  reportId: RoleReportIdSchema,
  workGroupId: WorkGroupIdSchema,
  kind: RoleReportKindSchema,
  recordedAt: IsoTimestampSchema,
  resultingWorkGroupState: WorkGroupStateSchema,
});
export type SubmitRoleReportOutput = z.infer<
  typeof SubmitRoleReportOutputSchema
>;

export const ListRoleReportsInputSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
  kind: RoleReportKindSchema.optional(),
});
export type ListRoleReportsInput = z.infer<typeof ListRoleReportsInputSchema>;

export const ListRoleReportsOutputSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
  reports: z.array(RoleReportRecordSchema),
});
export type ListRoleReportsOutput = z.infer<typeof ListRoleReportsOutputSchema>;
