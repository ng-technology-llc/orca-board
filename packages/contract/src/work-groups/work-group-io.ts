import { z } from "zod";
import {
  IsoTimestampSchema,
  ProjectIdSchema,
  WorkGroupIdSchema,
} from "../shared/identifiers.ts";
import { HubAlertSchema } from "../hub/hub-alerts.ts";
import {
  PositiveRevisionSchema,
  SafeSummaryTextSchema,
  ScopeChangeRequestIdSchema,
  ScopePatternSchema,
} from "../shared/collaboration-identifiers.ts";
import { RoleInstanceSchema } from "../roles/roles.ts";
import {
  FrozenScopeSchema,
  PlanDecisionSchema,
  ScopeChangeDecisionSchema,
  ScopeChangeRequestSchema,
  SubTaskSummarySchema,
  WorkGroupPlanSchema,
  WorkGroupStateSchema,
  WorkGroupSummarySchema,
  checkNonEmptyScopeDelta,
  type FrozenScope,
  type WorkGroupPlan,
  type WorkGroupState,
  type WorkGroupSummary,
} from "./work-groups.ts";

const PRE_APPROVAL_STATES: ReadonlySet<WorkGroupState> = new Set([
  "awaiting_plan",
  "awaiting_blind_review",
  "awaiting_plan_briefing",
  "awaiting_owner_approval",
]);

const POST_APPROVAL_STATES: ReadonlySet<WorkGroupState> = new Set([
  "awaiting_scope_lock",
  "executing",
  "awaiting_audit",
  "awaiting_panel_review",
  "awaiting_divergence_decision",
  "awaiting_final_report",
  "completed",
  "disbanded",
]);

function checkWorkGroupDetailInvariants(
  detail: {
    readonly summary: WorkGroupSummary;
    readonly plan: WorkGroupPlan | null;
    readonly frozenScope: FrozenScope | null;
  },
  ctx: z.RefinementCtx,
): void {
  const { summary, plan, frozenScope } = detail;
  if (plan !== null && summary.planRevision !== plan.planRevision) {
    ctx.addIssue({
      code: "custom",
      path: ["summary", "planRevision"],
      message: "summary.planRevision must match plan.planRevision",
    });
  }
  if (frozenScope !== null && summary.scopeRevision !== frozenScope.scopeRevision) {
    ctx.addIssue({
      code: "custom",
      path: ["summary", "scopeRevision"],
      message: "summary.scopeRevision must match frozenScope.scopeRevision",
    });
  }
  if (summary.track !== "full") {
    return;
  }
  if (PRE_APPROVAL_STATES.has(summary.state) && frozenScope !== null) {
    ctx.addIssue({
      code: "custom",
      path: ["frozenScope"],
      message: "frozenScope must be null before owner approves the plan",
    });
  }
  if (
    summary.state === "awaiting_owner_approval" &&
    (plan === null || plan.ownerBriefing === null)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["plan", "ownerBriefing"],
      message: "awaiting_owner_approval requires liaison ownerBriefing after blind review",
    });
  }
  if (POST_APPROVAL_STATES.has(summary.state) && frozenScope === null) {
    ctx.addIssue({
      code: "custom",
      path: ["frozenScope"],
      message: "frozenScope is required once a full-track work group passes owner approval",
    });
  }
}

export const WorkGroupDetailSchema = z
  .strictObject({
    summary: WorkGroupSummarySchema,
    plan: WorkGroupPlanSchema.nullable(),
    frozenScope: FrozenScopeSchema.nullable(),
    pendingScopeChange: ScopeChangeRequestSchema.nullable(),
    subTasks: z.array(SubTaskSummarySchema).max(100),
    roles: z.array(RoleInstanceSchema).max(50),
    activeAlerts: z.array(HubAlertSchema).max(100),
    alarmDeadlineAt: IsoTimestampSchema.nullable(),
    wakeCount: z.number().int().nonnegative(),
    maxWakeCount: z.number().int().min(1),
    bypassTurnCount: z.number().int().nonnegative(),
    maxBypassTurnCount: z.number().int().min(1),
  })
  .superRefine(checkWorkGroupDetailInvariants);
export type WorkGroupDetail = z.infer<typeof WorkGroupDetailSchema>;

export const ListWorkGroupsInputSchema = z.strictObject({
  projectId: ProjectIdSchema.optional(),
  includeDisbanded: z.boolean().optional(),
});
export type ListWorkGroupsInput = z.infer<typeof ListWorkGroupsInputSchema>;

export const ListWorkGroupsOutputSchema = z.strictObject({
  serverTime: IsoTimestampSchema,
  workGroups: z.array(WorkGroupSummarySchema),
  activeAlerts: z.array(HubAlertSchema),
});
export type ListWorkGroupsOutput = z.infer<typeof ListWorkGroupsOutputSchema>;

export const GetWorkGroupInputSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
});
export type GetWorkGroupInput = z.infer<typeof GetWorkGroupInputSchema>;

export const DecidePlanInputSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
  expectedPlanRevision: PositiveRevisionSchema,
  decision: PlanDecisionSchema,
  comment: SafeSummaryTextSchema.optional(),
});
export type DecidePlanInput = z.infer<typeof DecidePlanInputSchema>;

export const DecidePlanOutputSchema = z
  .strictObject({
    workGroupId: WorkGroupIdSchema,
    state: WorkGroupStateSchema,
    planRevision: PositiveRevisionSchema,
    decision: PlanDecisionSchema,
    frozenScope: FrozenScopeSchema.nullable(),
    scopeLockAcquired: z.boolean(),
    queuedBehindWorkGroupIds: z.array(WorkGroupIdSchema).max(50),
  })
  .superRefine((output, ctx) => {
    if (output.decision === "approve" && output.frozenScope === null) {
      ctx.addIssue({
        code: "custom",
        path: ["frozenScope"],
        message: "approving a plan must freeze scope into frozenScope",
      });
    }
    if (
      output.decision !== "approve" &&
      (output.frozenScope !== null || output.scopeLockAcquired)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["frozenScope"],
        message: "non-approved plan decision must not freeze or lock scope",
      });
    }
  });
export type DecidePlanOutput = z.infer<typeof DecidePlanOutputSchema>;

export const RequestScopeChangeInputSchema = z
  .strictObject({
    workGroupId: WorkGroupIdSchema,
    baseScopeRevision: PositiveRevisionSchema,
    addedPaths: z.array(ScopePatternSchema).max(100),
    removedPaths: z.array(ScopePatternSchema).max(100),
    rationale: SafeSummaryTextSchema,
  })
  .superRefine(checkNonEmptyScopeDelta);
export type RequestScopeChangeInput = z.infer<
  typeof RequestScopeChangeInputSchema
>;

export const RequestScopeChangeOutputSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
  request: ScopeChangeRequestSchema,
});
export type RequestScopeChangeOutput = z.infer<
  typeof RequestScopeChangeOutputSchema
>;

export const DecideScopeChangeInputSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
  requestId: ScopeChangeRequestIdSchema,
  expectedScopeRevision: PositiveRevisionSchema,
  decision: ScopeChangeDecisionSchema,
  comment: SafeSummaryTextSchema.optional(),
});
export type DecideScopeChangeInput = z.infer<
  typeof DecideScopeChangeInputSchema
>;

export const DecideScopeChangeOutputSchema = z
  .strictObject({
    workGroupId: WorkGroupIdSchema,
    request: ScopeChangeRequestSchema,
    frozenScope: FrozenScopeSchema,
  })
  .superRefine((output, ctx) => {
    if (output.request.status === "pending" || output.request.decidedAt === null) {
      ctx.addIssue({
        code: "custom",
        path: ["request", "status"],
        message: "decided scope change output must resolve status to approved or rejected with decidedAt",
      });
      return;
    }
    if (
      output.request.status === "approved" &&
      output.frozenScope.scopeRevision <= output.request.baseScopeRevision
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["frozenScope", "scopeRevision"],
        message: "approved scope change must increment frozenScope.scopeRevision above baseScopeRevision",
      });
    }
    if (
      output.request.status === "rejected" &&
      output.frozenScope.scopeRevision !== output.request.baseScopeRevision
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["frozenScope", "scopeRevision"],
        message: "rejected scope change must keep frozenScope.scopeRevision unchanged",
      });
    }
  });
export type DecideScopeChangeOutput = z.infer<
  typeof DecideScopeChangeOutputSchema
>;
