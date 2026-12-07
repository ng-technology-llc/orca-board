import { z } from "zod";
import {
  AgentIdSchema,
  IsoTimestampSchema,
  ProjectIdSchema,
  WorkGroupIdSchema,
} from "./identifiers.ts";
import { ErrorParamsSchema } from "./errors.ts";
import {
  GitCommitShaSchema,
  HubAlertIdSchema,
  IssueNumberSchema,
  PositiveRevisionSchema,
  SafeBodyTextSchema,
  SafeShortTextSchema,
  SafeSummaryTextSchema,
  ScopeChangeRequestIdSchema,
  ScopePatternSchema,
} from "./segment7-identifiers.ts";
import { PanelReviewSummarySchema } from "./segment7-panel.ts";
import { RoleInstanceSchema } from "./segment7-roles.ts";
import { RoleKindSchema } from "./vocabulary.ts";

export const WORK_GROUP_TRACKS = ["full", "fast_track"] as const;
export const WorkGroupTrackSchema = z.enum(WORK_GROUP_TRACKS);
export type WorkGroupTrack = z.infer<typeof WorkGroupTrackSchema>;

export const WORK_GROUP_STATES = [
  "awaiting_plan",
  "awaiting_blind_review",
  "awaiting_owner_approval",
  "awaiting_scope_lock",
  "executing",
  "awaiting_audit",
  "awaiting_panel_review",
  "awaiting_divergence_decision",
  "awaiting_final_report",
  "completed",
  "disbanded",
  "halted",
] as const;
export const WorkGroupStateSchema = z.enum(WORK_GROUP_STATES);
export type WorkGroupState = z.infer<typeof WorkGroupStateSchema>;

export const SUB_TASK_STATES = [
  "queued",
  "awaiting_acceptance_tests",
  "working",
  "awaiting_ci",
  "awaiting_verification",
  "awaiting_merge",
  "merged",
  "rework_required",
  "diagnosing",
  "halted",
  "cancelled",
] as const;
export const SubTaskStateSchema = z.enum(SUB_TASK_STATES);
export type SubTaskState = z.infer<typeof SubTaskStateSchema>;

export const PLAN_DECISIONS = ["approve", "request_changes", "reject"] as const;
export const PlanDecisionSchema = z.enum(PLAN_DECISIONS);
export type PlanDecision = z.infer<typeof PlanDecisionSchema>;

export const SCOPE_CHANGE_DECISIONS = ["approve", "reject"] as const;
export const ScopeChangeDecisionSchema = z.enum(SCOPE_CHANGE_DECISIONS);
export type ScopeChangeDecision = z.infer<typeof ScopeChangeDecisionSchema>;

export const BLIND_REVIEW_STATUSES = [
  "pending",
  "passed",
  "changes_requested",
  "skipped_fast_track",
] as const;
export const BlindReviewStatusSchema = z.enum(BLIND_REVIEW_STATUSES);
export type BlindReviewStatus = z.infer<typeof BlindReviewStatusSchema>;

export const HUB_ALERT_KINDS = [
  "circuit_breaker_tripped",
  "model_verification_mismatch",
  "single_provider_fallback",
  "ai_account_unisolated",
  "capability_missing",
  "quota_exhausted",
  "panel_divergence_pending",
  "bypass_turns_detected",
  "audit_deviation",
] as const;
export const HubAlertKindSchema = z.enum(HUB_ALERT_KINDS);
export type HubAlertKind = z.infer<typeof HubAlertKindSchema>;

export const HUB_ALERT_SEVERITIES = ["warning", "critical"] as const;
export const HubAlertSeveritySchema = z.enum(HUB_ALERT_SEVERITIES);
export type HubAlertSeverity = z.infer<typeof HubAlertSeveritySchema>;

export const HubAlertSchema = z.strictObject({
  alertId: HubAlertIdSchema,
  kind: HubAlertKindSchema,
  severity: HubAlertSeveritySchema,
  projectId: ProjectIdSchema,
  workGroupId: WorkGroupIdSchema.nullable(),
  issueNumber: IssueNumberSchema.nullable(),
  agentId: AgentIdSchema.nullable(),
  params: ErrorParamsSchema,
  createdAt: IsoTimestampSchema,
  resolvedAt: IsoTimestampSchema.nullable(),
});
export type HubAlert = z.infer<typeof HubAlertSchema>;

export const PlanScenarioSchema = z.strictObject({
  title: SafeShortTextSchema,
  description: SafeSummaryTextSchema,
});
export type PlanScenario = z.infer<typeof PlanScenarioSchema>;

export const PlanSubTaskSpecSchema = z.strictObject({
  issueNumber: IssueNumberSchema,
  title: SafeShortTextSchema,
  dependsOnIssueNumbers: z.array(IssueNumberSchema).max(50),
  targetPaths: z.array(ScopePatternSchema).min(1).max(100),
  isBugFix: z.boolean(),
});
export type PlanSubTaskSpec = z.infer<typeof PlanSubTaskSpecSchema>;

export const WorkGroupPlanSchema = z.strictObject({
  planRevision: PositiveRevisionSchema,
  plainSummary: SafeBodyTextSchema,
  scenarios: z.array(PlanScenarioSchema).min(1).max(20),
  plannedScope: z.array(ScopePatternSchema).min(1).max(200),
  subTasks: z.array(PlanSubTaskSpecSchema).min(1).max(100),
  blindReviewStatus: BlindReviewStatusSchema,
  blindReviewSummary: SafeBodyTextSchema.nullable(),
  submittedAt: IsoTimestampSchema,
});
export type WorkGroupPlan = z.infer<typeof WorkGroupPlanSchema>;

export const FrozenScopeSchema = z.strictObject({
  scopeRevision: PositiveRevisionSchema,
  planRevision: PositiveRevisionSchema,
  allowedPaths: z.array(ScopePatternSchema).min(1).max(200),
  frozenAt: IsoTimestampSchema,
  approvedByOwner: z.literal(true),
  locked: z.boolean(),
  queuedBehindWorkGroupIds: z.array(WorkGroupIdSchema).max(50),
});
export type FrozenScope = z.infer<typeof FrozenScopeSchema>;

export function checkNonEmptyScopeDelta(
  req: {
    readonly addedPaths: readonly string[];
    readonly removedPaths: readonly string[];
  },
  ctx: z.RefinementCtx,
): void {
  if (req.addedPaths.length === 0 && req.removedPaths.length === 0) {
    ctx.addIssue({
      code: "custom",
      path: ["addedPaths"],
      message: "scope change request must add or remove at least one path",
    });
  }
}

export const ScopeChangeRequestSchema = z
  .strictObject({
    requestId: ScopeChangeRequestIdSchema,
    baseScopeRevision: PositiveRevisionSchema,
    requestedByRole: RoleKindSchema,
    addedPaths: z.array(ScopePatternSchema).max(100),
    removedPaths: z.array(ScopePatternSchema).max(100),
    rationale: SafeSummaryTextSchema,
    status: z.enum(["pending", "approved", "rejected"]),
    requestedAt: IsoTimestampSchema,
    decidedAt: IsoTimestampSchema.nullable(),
  })
  .superRefine(checkNonEmptyScopeDelta);
export type ScopeChangeRequest = z.infer<typeof ScopeChangeRequestSchema>;

export const AutoMergeFactsSchema = z.strictObject({
  commitSha: GitCommitShaSchema.nullable(),
  ciPassed: z.boolean(),
  acceptanceTestsIntact: z.boolean(),
  bugReproFailedOnBase: z.boolean().nullable(),
  crossProviderVerified: z.boolean(),
  verifierPassed: z.boolean(),
  withinFrozenScope: z.boolean(),
  frontDeskPassed: z.boolean(),
  preserveAuthorNoreply: z.boolean(),
});
export type AutoMergeFacts = z.infer<typeof AutoMergeFactsSchema>;

export const SubTaskSummarySchema = z.strictObject({
  issueNumber: IssueNumberSchema,
  title: SafeShortTextSchema,
  state: SubTaskStateSchema,
  dependsOnIssueNumbers: z.array(IssueNumberSchema).max(50),
  isBugFix: z.boolean(),
  prNumber: z.number().int().min(1).nullable(),
  reworkCount: z.number().int().nonnegative(),
  workerAgentId: AgentIdSchema.nullable(),
  verifierAgentId: AgentIdSchema.nullable(),
  autoMergeFacts: AutoMergeFactsSchema,
  updatedAt: IsoTimestampSchema,
});
export type SubTaskSummary = z.infer<typeof SubTaskSummarySchema>;

export const TokenBudgetSummarySchema = z.strictObject({
  limitTokens: z.number().int().min(1),
  usedTokens: z.number().int().nonnegative(),
  estimatedTokens: z.number().int().nonnegative(),
  cachedReadTokens: z.number().int().nonnegative(),
  exceeded: z.boolean(),
});
export type TokenBudgetSummary = z.infer<typeof TokenBudgetSummarySchema>;

export const WorkGroupSummarySchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
  projectId: ProjectIdSchema,
  issueNumber: IssueNumberSchema,
  title: SafeShortTextSchema,
  track: WorkGroupTrackSchema,
  escalatedFromFastTrack: z.boolean(),
  state: WorkGroupStateSchema,
  planRevision: PositiveRevisionSchema.nullable(),
  scopeRevision: PositiveRevisionSchema.nullable(),
  subTaskCounts: z.strictObject({
    total: z.number().int().nonnegative(),
    merged: z.number().int().nonnegative(),
    active: z.number().int().nonnegative(),
    halted: z.number().int().nonnegative(),
  }),
  auditRound: z.number().int().nonnegative(),
  reworkCount: z.number().int().nonnegative(),
  tokenBudget: TokenBudgetSummarySchema,
  panelReview: PanelReviewSummarySchema.nullable(),
  hasPendingOwnerAction: z.boolean(),
  updatedAt: IsoTimestampSchema,
});
export type WorkGroupSummary = z.infer<typeof WorkGroupSummarySchema>;

export const WorkGroupDetailSchema = z.strictObject({
  summary: WorkGroupSummarySchema,
  plan: WorkGroupPlanSchema.nullable(),
  frozenScope: FrozenScopeSchema.nullable(),
  pendingScopeChange: ScopeChangeRequestSchema.nullable(),
  subTasks: z.array(SubTaskSummarySchema).max(100),
  roles: z.array(RoleInstanceSchema).max(50),
  activeAlerts: z.array(HubAlertSchema).max(100),
  alarmDeadlineAt: IsoTimestampSchema.nullable(),
  wakeCount: z.number().int().nonnegative(),
  bypassTurnCount: z.number().int().nonnegative(),
});
export type WorkGroupDetail = z.infer<typeof WorkGroupDetailSchema>;
