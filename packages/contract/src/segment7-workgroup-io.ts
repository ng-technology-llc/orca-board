import { z } from "zod";
import {
  IsoTimestampSchema,
  ProjectIdSchema,
  WorkGroupIdSchema,
} from "./identifiers.ts";
import {
  PositiveRevisionSchema,
  SafeSummaryTextSchema,
  ScopeChangeRequestIdSchema,
  ScopePatternSchema,
} from "./segment7-identifiers.ts";
import {
  FrozenScopeSchema,
  HubAlertSchema,
  PlanDecisionSchema,
  ScopeChangeDecisionSchema,
  ScopeChangeRequestSchema,
  WorkGroupStateSchema,
  WorkGroupSummarySchema,
  checkNonEmptyScopeDelta,
} from "./segment7-workgroups.ts";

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

export const DecideScopeChangeOutputSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
  request: ScopeChangeRequestSchema,
  frozenScope: FrozenScopeSchema,
});
export type DecideScopeChangeOutput = z.infer<
  typeof DecideScopeChangeOutputSchema
>;
