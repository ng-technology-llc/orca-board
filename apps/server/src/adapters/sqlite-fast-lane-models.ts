import {
  AcceptanceTestFileManifestSchema,
  GitCommitShaSchema,
  ProjectIdSchema,
  RoleInstanceIdSchema,
  RoleKindSchema,
  RoleQuestionAnswerSchema,
  RoleQuestionIdSchema,
  RoleQuestionOptionSchema,
  RoleQuestionStatusSchema,
  RoleReportIdSchema,
  RoleReportKindSchema,
  ScopePatternSchema,
  SubmitRoleReportInputSchema,
  WorkGroupIdSchema,
  parseJson,
  type AcceptanceTestFileManifest,
  type AutoMergeFacts,
  type ProjectId,
  type RoleInstanceId,
  type RoleQuestion,
  type RoleReportRecord,
  type WorkGroupId,
} from "@orca-board/contract";
import { z } from "zod";

type MergeApprovalStatus = "none" | "pending_owner" | "approved" | "rejected" | "merged";

export interface StoredWorkGroupSpec {
  readonly workGroupId: WorkGroupId;
  readonly projectId: ProjectId;
  readonly issueNumber: number;
  readonly title: string;
  readonly goal: string;
  readonly nonGoals: string;
  readonly verificationCriteria: string;
  readonly allowedPaths: readonly string[];
  readonly isBugFix: boolean;
  readonly tokenBudgetLimit: number;
  readonly allowUnisolatedFallback: boolean;
  readonly escalatedFromFastTrack: boolean;
  readonly escalationReason: string | null;
  readonly scopeLocked: boolean;
  readonly scopeRevision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StoredAcceptanceManifest {
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly commitSha: string;
  readonly testFiles: readonly AcceptanceTestFileManifest[];
  readonly sealedByRoleInstanceId: RoleInstanceId | null;
  readonly sealedAt: string;
}

export interface StoredMergeVerification {
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly prNumber: number | null;
  readonly facts: AutoMergeFacts;
  readonly approvalStatus: MergeApprovalStatus;
  readonly approvedCommitSha: string | null;
  readonly mergedAt: string | null;
  readonly mergeCommitSha: string | null;
  readonly updatedAt: string;
}

export interface StoredStep7Recovery {
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly restartAttempted: boolean;
  readonly diagnosticianInvoked: boolean;
  readonly escalatedToOwner: boolean;
  readonly lastTriggerReason: string | null;
  readonly updatedAt: string;
}

export interface StoredMergePolicyOverride {
  readonly autoMergeEnabled: boolean;
  readonly updatedAt: string;
}

const ScopePatternListSchema = z.array(ScopePatternSchema);
const AcceptanceManifestListSchema = z.array(AcceptanceTestFileManifestSchema);
const QuestionOptionsSchema = z.array(RoleQuestionOptionSchema);
const ApprovalStatusSchema = z.enum(["none", "pending_owner", "approved", "rejected", "merged"]);

export const WorkGroupSpecRowSchema = z.object({
  work_group_id: WorkGroupIdSchema,
  project_id: ProjectIdSchema,
  issue_number: z.number().int().min(1),
  title: z.string(),
  goal: z.string(),
  non_goals: z.string(),
  verification_criteria: z.string(),
  allowed_paths_json: z.string(),
  is_bug_fix: z.number().int().min(0).max(1),
  token_budget_limit: z.number().int().min(1),
  allow_unisolated_fallback: z.number().int().min(0).max(1),
  escalated_from_fast_track: z.number().int().min(0).max(1),
  escalation_reason: z.string().nullable(),
  scope_locked: z.number().int().min(0).max(1),
  scope_revision: z.number().int().min(1),
  created_at: z.string(),
  updated_at: z.string(),
});

export const AcceptanceManifestRowSchema = z.object({
  work_group_id: WorkGroupIdSchema,
  issue_number: z.number().int().min(1),
  commit_sha: GitCommitShaSchema,
  test_files_json: z.string(),
  sealed_by_role_instance_id: RoleInstanceIdSchema.nullable(),
  sealed_at: z.string(),
});

export const RoleReportRowSchema = z.object({
  report_id: RoleReportIdSchema,
  work_group_id: WorkGroupIdSchema,
  issue_number: z.number().int().min(1),
  kind: RoleReportKindSchema,
  submitted_by_role: RoleKindSchema,
  submitted_by_role_instance_id: RoleInstanceIdSchema.nullable(),
  payload_json: z.string(),
  recorded_at: z.string(),
});

export const RoleQuestionRowSchema = z.object({
  question_id: RoleQuestionIdSchema,
  question_number: z.number().int().min(1),
  project_id: ProjectIdSchema,
  work_group_id: WorkGroupIdSchema.nullable(),
  issue_number: z.number().int().min(1).nullable(),
  asked_by_role: RoleKindSchema,
  routed_by_liaison: z.number().int().min(0).max(1),
  summary: z.string(),
  details: z.string(),
  options_json: z.string(),
  status: RoleQuestionStatusSchema,
  answer_json: z.string().nullable(),
  asked_at: z.string(),
});

export const MergeVerificationRowSchema = z.object({
  work_group_id: WorkGroupIdSchema,
  issue_number: z.number().int().min(1),
  commit_sha: GitCommitShaSchema.nullable(),
  pr_number: z.number().int().min(1).nullable(),
  ci_passed: z.number().int().min(0).max(1),
  acceptance_tests_intact: z.number().int().min(0).max(1),
  acceptance_tests_executed_in_ci: z.number().int().min(0).max(1),
  bug_repro_failed_on_base: z.number().int().min(0).max(1).nullable(),
  cross_provider_verified: z.number().int().min(0).max(1),
  verifier_passed: z.number().int().min(0).max(1),
  within_frozen_scope: z.number().int().min(0).max(1),
  front_desk_passed: z.number().int().min(0).max(1),
  preserve_author_noreply: z.number().int().min(0).max(1),
  approval_status: ApprovalStatusSchema,
  approved_commit_sha: GitCommitShaSchema.nullable(),
  merged_at: z.string().nullable(),
  merge_commit_sha: GitCommitShaSchema.nullable(),
  updated_at: z.string(),
});

export const MergePolicyRowSchema = z.object({
  scope_key: z.string(),
  auto_merge_enabled: z.number().int().min(0).max(1),
  updated_at: z.string(),
});

export const Step7RecoveryRowSchema = z.object({
  work_group_id: WorkGroupIdSchema,
  issue_number: z.number().int().min(1),
  restart_attempted: z.number().int().min(0).max(1),
  diagnostician_invoked: z.number().int().min(0).max(1),
  escalated_to_owner: z.number().int().min(0).max(1),
  last_trigger_reason: z.string().nullable(),
  updated_at: z.string(),
});

export function mapWorkGroupSpecRow(row: z.infer<typeof WorkGroupSpecRowSchema>): StoredWorkGroupSpec {
  return {
    workGroupId: row.work_group_id, projectId: row.project_id, issueNumber: row.issue_number,
    title: row.title, goal: row.goal, nonGoals: row.non_goals,
    verificationCriteria: row.verification_criteria,
    allowedPaths: parseJson(row.allowed_paths_json, ScopePatternListSchema),
    isBugFix: row.is_bug_fix === 1, tokenBudgetLimit: row.token_budget_limit,
    allowUnisolatedFallback: row.allow_unisolated_fallback === 1,
    escalatedFromFastTrack: row.escalated_from_fast_track === 1,
    escalationReason: row.escalation_reason, scopeLocked: row.scope_locked === 1,
    scopeRevision: row.scope_revision, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

export function mapAcceptanceManifestRow(
  row: z.infer<typeof AcceptanceManifestRowSchema>,
): StoredAcceptanceManifest {
  return {
    workGroupId: row.work_group_id, issueNumber: row.issue_number, commitSha: row.commit_sha,
    testFiles: parseJson(row.test_files_json, AcceptanceManifestListSchema),
    sealedByRoleInstanceId: row.sealed_by_role_instance_id, sealedAt: row.sealed_at,
  };
}

export function mapRoleReportRow(row: z.infer<typeof RoleReportRowSchema>): RoleReportRecord {
  return {
    reportId: row.report_id,
    submittedByRole: row.submitted_by_role,
    submittedByRoleInstanceId: row.submitted_by_role_instance_id,
    recordedAt: row.recorded_at,
    payload: parseJson(row.payload_json, SubmitRoleReportInputSchema),
  };
}

export function mapRoleQuestionRow(row: z.infer<typeof RoleQuestionRowSchema>): RoleQuestion {
  return {
    questionId: row.question_id, questionNumber: row.question_number, projectId: row.project_id,
    workGroupId: row.work_group_id, issueNumber: row.issue_number, askedByRole: row.asked_by_role,
    routedByLiaison: row.routed_by_liaison === 1, summary: row.summary, details: row.details,
    options: parseJson(row.options_json, QuestionOptionsSchema), status: row.status,
    answer: row.answer_json === null ? null : parseJson(row.answer_json, RoleQuestionAnswerSchema),
    askedAt: row.asked_at,
  };
}

export function mapMergeVerificationRow(
  row: z.infer<typeof MergeVerificationRowSchema>,
): StoredMergeVerification {
  return {
    workGroupId: row.work_group_id, issueNumber: row.issue_number, prNumber: row.pr_number,
    facts: {
      commitSha: row.commit_sha,
      ciPassed: row.ci_passed === 1,
      acceptanceTestsIntact: row.acceptance_tests_intact === 1,
      acceptanceTestsExecutedInCi: row.acceptance_tests_executed_in_ci === 1,
      bugReproFailedOnBase: row.bug_repro_failed_on_base === null ? null : row.bug_repro_failed_on_base === 1,
      crossProviderVerified: row.cross_provider_verified === 1,
      verifierPassed: row.verifier_passed === 1,
      withinFrozenScope: row.within_frozen_scope === 1,
      frontDeskPassed: row.front_desk_passed === 1,
      preserveAuthorNoreply: row.preserve_author_noreply === 1,
    },
    approvalStatus: row.approval_status, approvedCommitSha: row.approved_commit_sha,
    mergedAt: row.merged_at, mergeCommitSha: row.merge_commit_sha, updatedAt: row.updated_at,
  };
}

export function mapStep7RecoveryRow(row: z.infer<typeof Step7RecoveryRowSchema>): StoredStep7Recovery {
  return {
    workGroupId: row.work_group_id, issueNumber: row.issue_number,
    restartAttempted: row.restart_attempted === 1,
    diagnosticianInvoked: row.diagnostician_invoked === 1,
    escalatedToOwner: row.escalated_to_owner === 1,
    lastTriggerReason: row.last_trigger_reason, updatedAt: row.updated_at,
  };
}
