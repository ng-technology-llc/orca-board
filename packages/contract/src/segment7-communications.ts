import { z } from "zod";
import {
  IsoTimestampSchema,
  RoleInstanceIdSchema,
  WorkGroupIdSchema,
} from "./identifiers.ts";
import {
  GitBlobOidSchema,
  GitCommitShaSchema,
  IssueNumberSchema,
  PanelReviewIdSchema,
  PositiveRevisionSchema,
  RoleReportIdSchema,
  SafeBodyTextSchema,
  SafeHttpsUrlSchema,
  SafeShortTextSchema,
  SafeSummaryTextSchema,
  SanitizedRepoRelativePathSchema,
  ScopePatternSchema,
  Sha256HexSchema,
} from "./segment7-identifiers.ts";
import {
  PanelConsensusItemSchema,
  PanelDivergenceItemSchema,
  PanelModelRefSchema,
} from "./segment7-panel.ts";
import {
  PlanScenarioSchema,
  PlanSubTaskSpecSchema,
  WorkGroupStateSchema,
} from "./segment7-workgroups.ts";
import { RoleKindSchema } from "./vocabulary.ts";

export * from "./segment7-questions.ts";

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
  planSummary: SafeBodyTextSchema,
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

/**
 * Submitted exclusively by `liaison` after blind review passes to present the
 * plan and concrete scenarios in plain language for owner approval (ADR 0009).
 */
const PlanBriefingSubmittedReportSchema = z.strictObject({
  ...ReportBaseFields,
  kind: z.literal("plan_briefing_submitted"),
  planRevision: PositiveRevisionSchema,
  plainSummary: SafeBodyTextSchema,
  scenarios: z.array(PlanScenarioSchema).min(1).max(20),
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

/**
 * Independent panel member submission: caller MUST NOT supply `provider` or
 * `model`; the server derives `(memberId, provider, verifiedModel)` strictly
 * from the caller's authenticated `roleInstanceId` credential.
 */
const PanelReviewSubmittedReportSchema = z.strictObject({
  ...ReportBaseFields,
  kind: z.literal("panel_review_submitted"),
  panelReviewId: PanelReviewIdSchema,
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
  "plan_briefing_submitted",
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
  PlanBriefingSubmittedReportSchema,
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
  submittedByRoleInstanceId: RoleInstanceIdSchema.nullable(),
  derivedModel: PanelModelRefSchema.nullable().optional(),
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

export const ListRoleReportsOutputSchema = z
  .strictObject({
    workGroupId: WorkGroupIdSchema,
    reports: z.array(RoleReportRecordSchema),
  })
  .superRefine((output, ctx) => {
    let synthesisCount = 0;
    const seenPanelMemberKeys = new Set<string>();
    for (let i = 0; i < output.reports.length; i += 1) {
      const rec = output.reports[i];
      if (rec === undefined) {
        continue;
      }
      if (rec.payload.kind === "panel_synthesis_submitted") {
        synthesisCount += 1;
        if (synthesisCount > 1) {
          ctx.addIssue({
            code: "custom",
            path: ["reports", i],
            message: "panel review synthesis may occur at most once per work group",
          });
        }
      }
      if (
        rec.payload.kind === "panel_review_submitted" &&
        rec.submittedByRoleInstanceId !== null
      ) {
        const key = `${rec.payload.panelReviewId}:${rec.submittedByRoleInstanceId}`;
        if (seenPanelMemberKeys.has(key)) {
          ctx.addIssue({
            code: "custom",
            path: ["reports", i],
            message: "duplicate panel_review_submitted for the same role instance",
          });
        }
        seenPanelMemberKeys.add(key);
      }
    }
  });
export type ListRoleReportsOutput = z.infer<typeof ListRoleReportsOutputSchema>;
