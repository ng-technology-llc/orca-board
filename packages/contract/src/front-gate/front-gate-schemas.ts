import { z } from "zod";
import {
  IsoTimestampSchema,
  MachineCodeSchema,
  ProjectIdSchema,
} from "../shared/identifiers.ts";
import {
  FrontGateBlockIdSchema,
  FrontGateBlockStatusSchema,
  FrontGateChannelSchema,
  FrontGateFindingCategorySchema,
  FrontGateFingerprintSchema,
  GitBranchNameSchema,
  GithubAllowedActionSchema,
  GithubLabelNameSchema,
  GithubRepoSlugSchema,
  MAX_GIT_BUNDLE_BASE64_CHARS,
  ResearchActionSchema,
  ResearchMemoIdSchema,
  isFindingCategoryApprovable,
} from "./front-gate-identifiers.ts";
import { IdentityKindSchema } from "../shared/vocabulary.ts";

/**
 * Single front-gate finding returned to callers and persisted to SQLite.
 * Strictly omits matched raw text, private rule patterns, and secret values.
 */
export const FrontGateFindingSchema = z
  .strictObject({
    category: FrontGateFindingCategorySchema,
    location: z.string().min(1).max(240),
    allowable: z.boolean(),
  })
  .superRefine((finding, ctx) => {
    if (finding.allowable && !isFindingCategoryApprovable(finding.category)) {
      ctx.addIssue({
        code: "custom",
        path: ["allowable"],
        message: `category ${finding.category} can never be marked allowable`,
      });
    }
  });
export type FrontGateFinding = z.infer<typeof FrontGateFindingSchema>;

export const FrontGateBlockedItemSchema = z
  .strictObject({
    id: FrontGateBlockIdSchema,
    createdAt: IsoTimestampSchema,
    status: FrontGateBlockStatusSchema,
    channel: FrontGateChannelSchema,
    action: z.string().min(1).max(64),
    projectId: ProjectIdSchema.nullable(),
    actorKind: IdentityKindSchema,
    actorLabel: z.string().min(1).max(160),
    targetSummary: z.string().min(1).max(200),
    contentFingerprint: FrontGateFingerprintSchema,
    allowable: z.boolean(),
    findings: z.array(FrontGateFindingSchema).min(1).max(200),
    approvedAt: IsoTimestampSchema.nullable(),
    approvedBy: z.literal("owner").nullable(),
    consumedAt: IsoTimestampSchema.nullable(),
  })
  .superRefine((item, ctx) => {
    const allAllowable = item.findings.every((f) => f.allowable);
    if (item.allowable !== allAllowable) {
      ctx.addIssue({
        code: "custom",
        path: ["allowable"],
        message: "item.allowable must match whether every finding is allowable",
      });
    }
    if ((item.status === "approved" || item.status === "consumed") && !item.allowable) {
      ctx.addIssue({
        code: "custom",
        path: ["status"],
        message: "non-allowable blocked item cannot have approved or consumed status",
      });
    }
    if (item.status === "consumed" && item.consumedAt === null) {
      ctx.addIssue({
        code: "custom",
        path: ["consumedAt"],
        message: "consumed blocked item must include consumedAt timestamp",
      });
    }
  });
export type FrontGateBlockedItem = z.infer<typeof FrontGateBlockedItemSchema>;

export const PushCodeSourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("machine_repo"),
    machineCode: MachineCodeSchema.optional(),
    repoPath: z.string().min(1).max(1024),
    baseRef: z.string().min(1).max(200).optional(),
  }),
  z.strictObject({
    kind: z.literal("bundle"),
    bundleBase64: z.string().min(1).max(MAX_GIT_BUNDLE_BASE64_CHARS),
  }),
]);
export type PushCodeSource = z.infer<typeof PushCodeSourceSchema>;

export const PushCodeInputSchema = z.strictObject({
  projectId: ProjectIdSchema,
  branch: GitBranchNameSchema,
  forceWithLease: z.boolean().optional(),
  source: PushCodeSourceSchema,
});
export type PushCodeInput = z.infer<typeof PushCodeInputSchema>;

export const PushCodeOutputSchema = z.discriminatedUnion("outcome", [
  z.strictObject({
    outcome: z.literal("pushed"),
    projectId: ProjectIdSchema,
    branch: GitBranchNameSchema,
    pushedCommitCount: z.number().int().nonnegative(),
    headSha: z.string().regex(/^[a-f0-9]{40}$/u),
    approvedBlockId: FrontGateBlockIdSchema.nullable(),
  }),
  z.strictObject({
    outcome: z.literal("blocked"),
    projectId: ProjectIdSchema,
    branch: GitBranchNameSchema,
    blockId: FrontGateBlockIdSchema,
    contentFingerprint: FrontGateFingerprintSchema,
    allowable: z.boolean(),
    findings: z.array(FrontGateFindingSchema).min(1),
  }),
]);
export type PushCodeOutput = z.infer<typeof PushCodeOutputSchema>;

const PositiveIssueNumberSchema = z.number().int().min(1).max(10_000_000);
const LabelListSchema = z.array(GithubLabelNameSchema).max(20);

export const GithubProxyOperationSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("issue_list"),
    state: z.enum(["open", "closed", "all"]).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    labels: LabelListSchema.optional(),
  }),
  z.strictObject({
    action: z.literal("issue_view"),
    issueNumber: PositiveIssueNumberSchema,
    includeComments: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal("pr_list"),
    state: z.enum(["open", "closed", "merged", "all"]).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }),
  z.strictObject({
    action: z.literal("pr_view"),
    prNumber: PositiveIssueNumberSchema,
    includeComments: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal("pr_checks"),
    prNumber: PositiveIssueNumberSchema,
  }),
  z.strictObject({
    action: z.literal("pr_diff"),
    prNumber: PositiveIssueNumberSchema,
  }),
  z.strictObject({
    action: z.literal("repo_view"),
  }),
  z.strictObject({
    action: z.literal("issue_create"),
    title: z.string().min(1).max(256),
    body: z.string().max(200_000),
    labels: LabelListSchema.optional(),
  }),
  z.strictObject({
    action: z.literal("issue_comment"),
    issueNumber: PositiveIssueNumberSchema,
    body: z.string().min(1).max(200_000),
  }),
  z.strictObject({
    action: z.literal("issue_edit"),
    issueNumber: PositiveIssueNumberSchema,
    title: z.string().min(1).max(256).optional(),
    body: z.string().max(200_000).optional(),
    addLabels: LabelListSchema.optional(),
    removeLabels: LabelListSchema.optional(),
  }),
  z.strictObject({
    action: z.literal("pr_create"),
    title: z.string().min(1).max(256),
    body: z.string().max(200_000),
    head: GitBranchNameSchema,
    base: GitBranchNameSchema.optional(),
    draft: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal("pr_comment"),
    prNumber: PositiveIssueNumberSchema,
    body: z.string().min(1).max(200_000),
  }),
  z.strictObject({
    action: z.literal("pr_edit"),
    prNumber: PositiveIssueNumberSchema,
    title: z.string().min(1).max(256).optional(),
    body: z.string().max(200_000).optional(),
    addLabels: LabelListSchema.optional(),
    removeLabels: LabelListSchema.optional(),
  }),
  z.strictObject({
    action: z.literal("pr_review"),
    prNumber: PositiveIssueNumberSchema,
    event: z.enum(["COMMENT", "APPROVE", "REQUEST_CHANGES"]),
    body: z.string().min(1).max(200_000),
  }),
]);
export type GithubProxyOperation = z.infer<typeof GithubProxyOperationSchema>;

export const GithubProxyInputSchema = z.strictObject({
  projectId: ProjectIdSchema,
  operation: GithubProxyOperationSchema,
});
export type GithubProxyInput = z.infer<typeof GithubProxyInputSchema>;

export const GithubProxyOutputSchema = z.discriminatedUnion("outcome", [
  z.strictObject({
    outcome: z.literal("completed"),
    action: GithubAllowedActionSchema,
    repo: GithubRepoSlugSchema,
    data: z.unknown(),
    approvedBlockId: FrontGateBlockIdSchema.nullable(),
  }),
  z.strictObject({
    outcome: z.literal("blocked"),
    action: GithubAllowedActionSchema,
    repo: GithubRepoSlugSchema,
    blockId: FrontGateBlockIdSchema,
    contentFingerprint: FrontGateFingerprintSchema,
    allowable: z.boolean(),
    findings: z.array(FrontGateFindingSchema).min(1),
  }),
]);
export type GithubProxyOutput = z.infer<typeof GithubProxyOutputSchema>;

export const ResearchProxyInputSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("search"),
    query: z.string().min(1).max(200),
    pageSize: z.number().int().min(1).max(50).optional(),
  }),
  z.strictObject({
    action: z.literal("get"),
    memoId: ResearchMemoIdSchema,
  }),
  z.strictObject({
    action: z.literal("create"),
    content: z.string().min(1).max(200_000),
    visibility: z.literal("PROTECTED").optional(),
  }),
  z.strictObject({
    action: z.literal("update"),
    memoId: ResearchMemoIdSchema,
    content: z.string().min(1).max(200_000),
  }),
]);
export type ResearchProxyInput = z.infer<typeof ResearchProxyInputSchema>;

export const ResearchProxyOutputSchema = z.discriminatedUnion("outcome", [
  z.strictObject({
    outcome: z.literal("completed"),
    action: ResearchActionSchema,
    data: z.unknown(),
    approvedBlockId: FrontGateBlockIdSchema.nullable(),
  }),
  z.strictObject({
    outcome: z.literal("blocked"),
    action: ResearchActionSchema,
    blockId: FrontGateBlockIdSchema,
    contentFingerprint: FrontGateFingerprintSchema,
    allowable: z.boolean(),
    findings: z.array(FrontGateFindingSchema).min(1),
  }),
]);
export type ResearchProxyOutput = z.infer<typeof ResearchProxyOutputSchema>;

export const ListFrontGateBlockedInputSchema = z.strictObject({
  status: z.enum(["pending", "approved", "consumed", "all"]).optional(),
  limit: z.number().int().min(1).max(200).optional(),
});
export type ListFrontGateBlockedInput = z.infer<
  typeof ListFrontGateBlockedInputSchema
>;

export const ListFrontGateBlockedOutputSchema = z.strictObject({
  serverTime: IsoTimestampSchema,
  pendingCount: z.number().int().nonnegative(),
  items: z.array(FrontGateBlockedItemSchema),
});
export type ListFrontGateBlockedOutput = z.infer<
  typeof ListFrontGateBlockedOutputSchema
>;

export const ApproveFrontGateBlockedInputSchema = z.strictObject({
  blockId: FrontGateBlockIdSchema,
  expectedFingerprint: FrontGateFingerprintSchema,
});
export type ApproveFrontGateBlockedInput = z.infer<
  typeof ApproveFrontGateBlockedInputSchema
>;

export const ApproveFrontGateBlockedOutputSchema = z.strictObject({
  item: FrontGateBlockedItemSchema,
});
export type ApproveFrontGateBlockedOutput = z.infer<
  typeof ApproveFrontGateBlockedOutputSchema
>;
