import { z } from "zod";
import {
  AgentIdSchema,
  IsoTimestampSchema,
  ProjectIdSchema,
  WorkGroupIdSchema,
} from "../shared/identifiers.ts";
import {
  GitCommitShaSchema,
  IssueNumberSchema,
  PositiveRevisionSchema,
  SafeBodyTextSchema,
  SafeShortTextSchema,
  SafeSummaryTextSchema,
  ScopeChangeRequestIdSchema,
  ScopePatternSchema,
} from "../shared/collaboration-identifiers.ts";
import { PanelReviewSummarySchema } from "./panel-reviews.ts";

export const WORK_GROUP_TRACKS = ["full", "fast_track"] as const;
export const WorkGroupTrackSchema = z.enum(WORK_GROUP_TRACKS);
export type WorkGroupTrack = z.infer<typeof WorkGroupTrackSchema>;

export const WORK_GROUP_STATES = [
  "awaiting_plan",
  "awaiting_blind_review",
  "awaiting_plan_briefing",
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
  "escalated",
  "stopped_for_owner",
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
  "awaiting_owner_merge_approval",
  "merging",
  "merged",
  "rework_required",
  "diagnosing",
  "halted",
  "cancelled",
  "escalated_to_full_track",
  "stopped_for_owner",
] as const;
export const SubTaskStateSchema = z.enum(SUB_TASK_STATES);
export type SubTaskState = z.infer<typeof SubTaskStateSchema>;

export const FAST_LANE_STATE_I18N_KEYS = {
  workGroupEscalated: "board.work_group_state.escalated",
  workGroupStoppedForOwner: "board.work_group_state.stopped_for_owner",
  subTaskAwaitingOwnerMergeApproval: "board.sub_task_state.awaiting_owner_merge_approval",
  subTaskMerging: "board.sub_task_state.merging",
  subTaskEscalatedToFullTrack: "board.sub_task_state.escalated_to_full_track",
  subTaskStoppedForOwner: "board.sub_task_state.stopped_for_owner",
} as const;

export const PLAN_DECISIONS = ["approve", "request_changes", "reject"] as const;
export const PlanDecisionSchema = z.enum(PLAN_DECISIONS);
export type PlanDecision = z.infer<typeof PlanDecisionSchema>;

export const SCOPE_CHANGE_DECISIONS = ["approve", "reject"] as const;
export const ScopeChangeDecisionSchema = z.enum(SCOPE_CHANGE_DECISIONS);
export type ScopeChangeDecision = z.infer<typeof ScopeChangeDecisionSchema>;

export const SCOPE_CHANGE_REQUESTERS = ["owner", "planner"] as const;
export const ScopeChangeRequesterSchema = z.enum(SCOPE_CHANGE_REQUESTERS);
export type ScopeChangeRequester = z.infer<typeof ScopeChangeRequesterSchema>;

export const BLIND_REVIEW_STATUSES = [
  "pending",
  "passed",
  "changes_requested",
  "skipped_fast_track",
] as const;
export const BlindReviewStatusSchema = z.enum(BLIND_REVIEW_STATUSES);
export type BlindReviewStatus = z.infer<typeof BlindReviewStatusSchema>;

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

/**
 * Plain-language summary and concrete scenarios authored by the project's
 * liaison after blind review passes so the owner can approve (ADR 0009 Step 3).
 */
export const PlanOwnerBriefingSchema = z.strictObject({
  plainSummary: SafeBodyTextSchema,
  scenarios: z.array(PlanScenarioSchema).min(1).max(20),
  submittedAt: IsoTimestampSchema,
});
export type PlanOwnerBriefing = z.infer<typeof PlanOwnerBriefingSchema>;

export const WorkGroupPlanSchema = z.strictObject({
  planRevision: PositiveRevisionSchema,
  planSummary: SafeBodyTextSchema,
  plannedScope: z.array(ScopePatternSchema).min(1).max(200),
  subTasks: z.array(PlanSubTaskSpecSchema).min(1).max(100),
  blindReviewStatus: BlindReviewStatusSchema,
  blindReviewSummary: SafeBodyTextSchema.nullable(),
  ownerBriefing: PlanOwnerBriefingSchema.nullable(),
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
    requestedBy: ScopeChangeRequesterSchema,
    addedPaths: z.array(ScopePatternSchema).max(100),
    removedPaths: z.array(ScopePatternSchema).max(100),
    rationale: SafeSummaryTextSchema,
    status: z.enum(["pending", "approved", "rejected"]),
    requestedAt: IsoTimestampSchema,
    decidedAt: IsoTimestampSchema.nullable(),
  })
  .superRefine((req, ctx) => {
    checkNonEmptyScopeDelta(req, ctx);
    if (req.status === "pending" && req.decidedAt !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["decidedAt"],
        message: "pending scope change request must have decidedAt=null",
      });
    }
    if (req.status !== "pending" && req.decidedAt === null) {
      ctx.addIssue({
        code: "custom",
        path: ["decidedAt"],
        message: "decided scope change request must record decidedAt",
      });
    }
  });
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
  maxReworkCount: z.number().int().min(1),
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

export const WorkGroupSummarySchema = z
  .strictObject({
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
    maxAuditRounds: z.number().int().min(1),
    reworkCount: z.number().int().nonnegative(),
    maxReworkCount: z.number().int().min(1),
    tokenBudget: TokenBudgetSummarySchema,
    panelReview: PanelReviewSummarySchema.nullable(),
    hasPendingOwnerAction: z.boolean(),
    updatedAt: IsoTimestampSchema,
  })
  .superRefine((summary, ctx) => {
    if (summary.panelReview !== null && summary.track === "fast_track") {
      ctx.addIssue({
        code: "custom",
        path: ["panelReview"],
        message: "fast_track work groups do not run audit or panel review",
      });
    }
    if (summary.panelReview !== null && summary.auditRound < 2) {
      ctx.addIssue({
        code: "custom",
        path: ["panelReview"],
        message: "panelReview may only exist after auditRound >= 2",
      });
    }
  });
export type WorkGroupSummary = z.infer<typeof WorkGroupSummarySchema>;
