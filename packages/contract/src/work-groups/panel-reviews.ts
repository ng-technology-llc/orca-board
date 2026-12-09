import { z } from "zod";
import { IsoTimestampSchema, WorkGroupIdSchema } from "../shared/identifiers.ts";
import {
  DivergenceIdSchema,
  IssueNumberSchema,
  ModelNameSchema,
  PanelItemIdSchema,
  PanelMemberIdSchema,
  PanelReviewIdSchema,
  SafeBodyTextSchema,
  SafeOptionIdSchema,
  SafeShortTextSchema,
  SafeSummaryTextSchema,
} from "../shared/collaboration-identifiers.ts";
import { AgentProviderSchema } from "../shared/vocabulary.ts";

export const PANEL_REVIEW_STATUSES = [
  "collecting",
  "synthesizing",
  "consensus_applied",
  "awaiting_owner_decision",
  "resolved",
  "failed",
] as const;
export const PanelReviewStatusSchema = z.enum(PANEL_REVIEW_STATUSES);
export type PanelReviewStatus = z.infer<typeof PanelReviewStatusSchema>;

export const PANEL_MEMBER_STATUSES = ["pending", "submitted", "failed"] as const;
export const PanelMemberStatusSchema = z.enum(PANEL_MEMBER_STATUSES);
export type PanelMemberStatus = z.infer<typeof PanelMemberStatusSchema>;

export const PanelModelRefSchema = z.strictObject({
  provider: AgentProviderSchema,
  model: ModelNameSchema,
});
export type PanelModelRef = z.infer<typeof PanelModelRefSchema>;

export const PanelMemberOpinionSchema = z.strictObject({
  memberId: PanelMemberIdSchema,
  provider: AgentProviderSchema,
  model: ModelNameSchema,
  status: PanelMemberStatusSchema,
  summary: SafeBodyTextSchema.nullable(),
  recommendedIssueChanges: z.array(SafeSummaryTextSchema).max(30),
  submittedAt: IsoTimestampSchema.nullable(),
});
export type PanelMemberOpinion = z.infer<typeof PanelMemberOpinionSchema>;

export const PanelConsensusItemSchema = z.strictObject({
  itemId: PanelItemIdSchema,
  title: SafeShortTextSchema,
  description: SafeSummaryTextSchema,
  appliedToIssue: z.boolean(),
});
export type PanelConsensusItem = z.infer<typeof PanelConsensusItemSchema>;

export const PanelDivergenceOptionSchema = z.strictObject({
  optionId: SafeOptionIdSchema,
  supportedBy: z.array(PanelModelRefSchema).min(1).max(6),
  position: SafeSummaryTextSchema,
  tradeoffs: SafeSummaryTextSchema,
});
export type PanelDivergenceOption = z.infer<typeof PanelDivergenceOptionSchema>;

export const PanelDivergenceResolutionSchema = z.strictObject({
  chosenOptionId: SafeOptionIdSchema.nullable(),
  ownerNote: SafeBodyTextSchema,
  decidedAt: IsoTimestampSchema,
});
export type PanelDivergenceResolution = z.infer<
  typeof PanelDivergenceResolutionSchema
>;

export const PanelDivergenceItemSchema = z
  .strictObject({
    divergenceId: DivergenceIdSchema,
    topic: SafeShortTextSchema,
    question: SafeSummaryTextSchema,
    options: z.array(PanelDivergenceOptionSchema).min(2).max(6),
    resolution: PanelDivergenceResolutionSchema.nullable(),
  })
  .superRefine((item, ctx) => {
    const optionIds = new Set<string>();
    for (let i = 0; i < item.options.length; i += 1) {
      const opt = item.options[i];
      if (opt === undefined) {
        continue;
      }
      if (optionIds.has(opt.optionId)) {
        ctx.addIssue({
          code: "custom",
          path: ["options", i, "optionId"],
          message: "duplicate optionId in panel divergence item",
        });
      }
      optionIds.add(opt.optionId);
    }
    if (
      item.resolution !== null &&
      item.resolution.chosenOptionId !== null &&
      !optionIds.has(item.resolution.chosenOptionId)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["resolution", "chosenOptionId"],
        message: "chosenOptionId must match one of the divergence options",
      });
    }
  });
export type PanelDivergenceItem = z.infer<typeof PanelDivergenceItemSchema>;

const NON_TERMINAL_PANEL_STATUSES: ReadonlySet<PanelReviewStatus> = new Set([
  "collecting",
  "synthesizing",
  "awaiting_owner_decision",
]);

function checkPanelReviewMembers(
  panel: {
    readonly singleProviderFallback: boolean;
    readonly members: readonly PanelMemberOpinion[];
  },
  ctx: z.RefinementCtx,
): void {
  const seenMemberIds = new Set<string>();
  const seenProviderModels = new Set<string>();
  const distinctProviders = new Set<string>();
  for (let i = 0; i < panel.members.length; i += 1) {
    const m = panel.members[i];
    if (m === undefined) {
      continue;
    }
    if (seenMemberIds.has(m.memberId)) {
      ctx.addIssue({
        code: "custom",
        path: ["members", i, "memberId"],
        message: "duplicate memberId in panel review members",
      });
    }
    seenMemberIds.add(m.memberId);
    const pmKey = `${m.provider}:${m.model}`;
    if (seenProviderModels.has(pmKey)) {
      ctx.addIssue({
        code: "custom",
        path: ["members", i],
        message: "duplicate (provider, model) pair in panel review members",
      });
    }
    seenProviderModels.add(pmKey);
    distinctProviders.add(m.provider);
  }
  if (!panel.singleProviderFallback && distinctProviders.size < 2) {
    ctx.addIssue({
      code: "custom",
      path: ["members"],
      message:
        "panel review requires at least 2 distinct providers unless singleProviderFallback is true",
    });
  }
}

function checkPanelReviewStatusInvariants(
  panel: {
    readonly status: PanelReviewStatus;
    readonly resolvedAt: string | null;
    readonly divergences: readonly PanelDivergenceItem[];
  },
  ctx: z.RefinementCtx,
): void {
  if (panel.status === "awaiting_owner_decision" && panel.divergences.length === 0) {
    ctx.addIssue({
      code: "custom",
      path: ["divergences"],
      message: "awaiting_owner_decision status requires at least one divergence item",
    });
  }
  if (NON_TERMINAL_PANEL_STATUSES.has(panel.status) && panel.resolvedAt !== null) {
    ctx.addIssue({
      code: "custom",
      path: ["resolvedAt"],
      message: "non-terminal panel review must have resolvedAt=null",
    });
  }
  if (panel.status !== "resolved") {
    return;
  }
  if (panel.resolvedAt === null) {
    ctx.addIssue({
      code: "custom",
      path: ["resolvedAt"],
      message: "resolved panel review must record resolvedAt",
    });
  }
  for (let i = 0; i < panel.divergences.length; i += 1) {
    const div = panel.divergences[i];
    if (div !== undefined && div.resolution === null) {
      ctx.addIssue({
        code: "custom",
        path: ["divergences", i, "resolution"],
        message: "every divergence must carry a resolution when panel review is resolved",
      });
    }
  }
}

/**
 * Multi-model panel review triggered at most once per issue when the 2nd audit
 * fails with root cause traced to the issue or plan (ADR 0020 & decisions #54).
 */
export const PanelReviewSchema = z
  .strictObject({
    panelReviewId: PanelReviewIdSchema,
    workGroupId: WorkGroupIdSchema,
    issueNumber: IssueNumberSchema,
    triggeredByAuditRound: z.literal(2),
    rootCauseScope: z.literal("plan_or_issue"),
    status: PanelReviewStatusSchema,
    plannerProvider: AgentProviderSchema,
    synthesizerProvider: AgentProviderSchema,
    singleProviderFallback: z.boolean(),
    members: z.array(PanelMemberOpinionSchema).min(1).max(6),
    consensusItems: z.array(PanelConsensusItemSchema).max(50),
    divergences: z.array(PanelDivergenceItemSchema).max(20),
    createdAt: IsoTimestampSchema,
    resolvedAt: IsoTimestampSchema.nullable(),
  })
  .superRefine((panel, ctx) => {
    if (
      !panel.singleProviderFallback &&
      panel.synthesizerProvider === panel.plannerProvider
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["synthesizerProvider"],
        message:
          "panel synthesizer must use a different provider from planner unless singleProviderFallback is true",
      });
    }
    checkPanelReviewMembers(panel, ctx);
    checkPanelReviewStatusInvariants(panel, ctx);
  });
export type PanelReview = z.infer<typeof PanelReviewSchema>;

export const PanelReviewSummarySchema = z.strictObject({
  panelReviewId: PanelReviewIdSchema,
  status: PanelReviewStatusSchema,
  consensusCount: z.number().int().nonnegative(),
  unresolvedDivergenceCount: z.number().int().nonnegative(),
});
export type PanelReviewSummary = z.infer<typeof PanelReviewSummarySchema>;

export const GetPanelReviewInputSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
});
export type GetPanelReviewInput = z.infer<typeof GetPanelReviewInputSchema>;

export const GetPanelReviewOutputSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
  panelReview: PanelReviewSchema.nullable(),
});
export type GetPanelReviewOutput = z.infer<typeof GetPanelReviewOutputSchema>;

export const PanelDivergenceDecisionInputItemSchema = z.strictObject({
  divergenceId: DivergenceIdSchema,
  chosenOptionId: SafeOptionIdSchema.nullable(),
  ownerNote: SafeBodyTextSchema,
});
export type PanelDivergenceDecisionInputItem = z.infer<
  typeof PanelDivergenceDecisionInputItemSchema
>;

export const DecidePanelDivergencesInputSchema = z
  .strictObject({
    workGroupId: WorkGroupIdSchema,
    panelReviewId: PanelReviewIdSchema,
    decisions: z.array(PanelDivergenceDecisionInputItemSchema).min(1).max(20),
  })
  .superRefine((input, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < input.decisions.length; i += 1) {
      const item = input.decisions[i];
      if (item === undefined) {
        continue;
      }
      if (seen.has(item.divergenceId)) {
        ctx.addIssue({
          code: "custom",
          path: ["decisions", i, "divergenceId"],
          message: "duplicate divergenceId in owner panel decisions",
        });
      }
      seen.add(item.divergenceId);
    }
  });
export type DecidePanelDivergencesInput = z.infer<
  typeof DecidePanelDivergencesInputSchema
>;
