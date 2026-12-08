import { z } from "zod";
import {
  IsoTimestampSchema,
  ProjectIdSchema,
  WorkGroupIdSchema,
} from "./identifiers.ts";
import {
  GitCommitShaSchema,
  IssueNumberSchema,
  SafeBodyTextSchema,
  SafeShortTextSchema,
  SafeSummaryTextSchema,
  ScopePatternSchema,
} from "./segment7-identifiers.ts";
import {
  AutoMergeFactsSchema,
  SubTaskStateSchema,
  WorkGroupStateSchema,
  WorkGroupTrackSchema,
} from "./segment7-workgroups.ts";
import { RoleKindSchema } from "./vocabulary.ts";

export const MERGE_DECISIONS = ["approve", "reject"] as const;
export const MergeDecisionSchema = z.enum(MERGE_DECISIONS);
export type MergeDecision = z.infer<typeof MergeDecisionSchema>;

export const TASK_ACCOUNTING_OUTCOMES = [
  "in_progress",
  "completed",
  "escalated",
  "halted",
  "disbanded",
] as const;
export const TaskAccountingOutcomeSchema = z.enum(TASK_ACCOUNTING_OUTCOMES);
export type TaskAccountingOutcome = z.infer<typeof TaskAccountingOutcomeSchema>;

export const CreateFastTrackWorkGroupInputSchema = z.strictObject({
  projectId: ProjectIdSchema,
  issueNumber: IssueNumberSchema,
  title: SafeShortTextSchema,
  goal: SafeBodyTextSchema,
  nonGoals: SafeBodyTextSchema,
  verificationCriteria: SafeBodyTextSchema,
  allowedPaths: z.array(ScopePatternSchema).min(1).max(3),
  isBugFix: z.boolean().optional(),
  tokenBudgetLimit: z.number().int().min(1000).max(50_000_000).optional(),
  allowUnisolatedFallback: z.boolean().optional(),
});
export type CreateFastTrackWorkGroupInput = z.infer<
  typeof CreateFastTrackWorkGroupInputSchema
>;

export const CreateFastTrackWorkGroupOutputSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
  projectId: ProjectIdSchema,
  issueNumber: IssueNumberSchema,
  track: z.literal("fast_track"),
  state: WorkGroupStateSchema,
  subTaskState: SubTaskStateSchema,
  scopeLockAcquired: z.boolean(),
  queuedBehindWorkGroupIds: z.array(WorkGroupIdSchema).max(50),
  createdAt: IsoTimestampSchema,
});
export type CreateFastTrackWorkGroupOutput = z.infer<
  typeof CreateFastTrackWorkGroupOutputSchema
>;

export const DecideMergeInputSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
  issueNumber: IssueNumberSchema,
  expectedCommitSha: GitCommitShaSchema,
  decision: MergeDecisionSchema,
  comment: SafeSummaryTextSchema.optional(),
});
export type DecideMergeInput = z.infer<typeof DecideMergeInputSchema>;

export const DecideMergeOutputSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
  issueNumber: IssueNumberSchema,
  commitSha: GitCommitShaSchema,
  decision: MergeDecisionSchema,
  subTaskState: SubTaskStateSchema,
  workGroupState: WorkGroupStateSchema,
  merged: z.boolean(),
  mergeCommitSha: GitCommitShaSchema.nullable(),
  autoMergeFacts: AutoMergeFactsSchema,
  decidedAt: IsoTimestampSchema,
});
export type DecideMergeOutput = z.infer<typeof DecideMergeOutputSchema>;

export const MergePolicySchema = z.strictObject({
  autoMergeEnabled: z.boolean(),
  source: z.enum(["config_default", "owner_override"]),
  updatedAt: IsoTimestampSchema,
});
export type MergePolicy = z.infer<typeof MergePolicySchema>;

export const SetMergePolicyInputSchema = z.strictObject({
  autoMergeEnabled: z.boolean(),
});
export type SetMergePolicyInput = z.infer<typeof SetMergePolicyInputSchema>;

export const RoleTokenUsageBreakdownSchema = z.strictObject({
  role: RoleKindSchema,
  inputTokens: z.number().int().nonnegative(),
  cacheCreationInputTokens: z.number().int().nonnegative(),
  cacheReadInputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  effectiveTokens: z.number().int().nonnegative(),
  estimatedTokens: z.number().int().nonnegative(),
});
export type RoleTokenUsageBreakdown = z.infer<
  typeof RoleTokenUsageBreakdownSchema
>;

export const TaskTokenLedgerSchema = z.strictObject({
  inputTokens: z.number().int().nonnegative(),
  cacheCreationInputTokens: z.number().int().nonnegative(),
  cacheReadInputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  effectiveTokens: z.number().int().nonnegative(),
  estimatedTokens: z.number().int().nonnegative(),
  budgetLimitTokens: z.number().int().min(1),
  budgetExceeded: z.boolean(),
  byRole: z.array(RoleTokenUsageBreakdownSchema).max(16),
});
export type TaskTokenLedger = z.infer<typeof TaskTokenLedgerSchema>;

export const PostMergeIssueRecordSchema = z.strictObject({
  recordId: z.string().min(4).max(80),
  linkedIssueNumber: IssueNumberSchema.nullable(),
  summary: SafeSummaryTextSchema,
  recordedAt: IsoTimestampSchema,
});
export type PostMergeIssueRecord = z.infer<typeof PostMergeIssueRecordSchema>;

export const TaskAccountingRecordSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
  projectId: ProjectIdSchema,
  issueNumber: IssueNumberSchema,
  track: WorkGroupTrackSchema,
  outcome: TaskAccountingOutcomeSchema,
  startedAt: IsoTimestampSchema,
  completedAt: IsoTimestampSchema.nullable(),
  durationMs: z.number().int().nonnegative(),
  tokenLedger: TaskTokenLedgerSchema,
  ownerInterventionCount: z.number().int().nonnegative(),
  reworkRounds: z.number().int().nonnegative(),
  postMergeIssueCount: z.number().int().nonnegative(),
  postMergeIssues: z.array(PostMergeIssueRecordSchema).max(200),
  updatedAt: IsoTimestampSchema,
});
export type TaskAccountingRecord = z.infer<typeof TaskAccountingRecordSchema>;

export const GetTaskAccountingInputSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
});
export type GetTaskAccountingInput = z.infer<
  typeof GetTaskAccountingInputSchema
>;

export const ListTaskAccountingInputSchema = z.strictObject({
  projectId: ProjectIdSchema.optional(),
  track: WorkGroupTrackSchema.optional(),
  outcome: TaskAccountingOutcomeSchema.optional(),
  limit: z.number().int().min(1).max(200).optional(),
});
export type ListTaskAccountingInput = z.infer<
  typeof ListTaskAccountingInputSchema
>;

export const TaskAccountingSummarySchema = z.strictObject({
  totalTasks: z.number().int().nonnegative(),
  completedTasks: z.number().int().nonnegative(),
  escalatedTasks: z.number().int().nonnegative(),
  haltedTasks: z.number().int().nonnegative(),
  totalEffectiveTokens: z.number().int().nonnegative(),
  totalOwnerInterventions: z.number().int().nonnegative(),
  totalReworkRounds: z.number().int().nonnegative(),
  totalPostMergeIssues: z.number().int().nonnegative(),
  averageDurationMs: z.number().int().nonnegative(),
});
export type TaskAccountingSummary = z.infer<typeof TaskAccountingSummarySchema>;

export const ListTaskAccountingOutputSchema = z.strictObject({
  serverTime: IsoTimestampSchema,
  summary: TaskAccountingSummarySchema,
  tasks: z.array(TaskAccountingRecordSchema),
});
export type ListTaskAccountingOutput = z.infer<
  typeof ListTaskAccountingOutputSchema
>;

export const RecordPostMergeIssueInputSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
  linkedIssueNumber: IssueNumberSchema.optional(),
  summary: SafeSummaryTextSchema,
});
export type RecordPostMergeIssueInput = z.infer<
  typeof RecordPostMergeIssueInputSchema
>;

export const RecordPostMergeIssueOutputSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
  postMergeIssueCount: z.number().int().min(1),
  record: PostMergeIssueRecordSchema,
});
export type RecordPostMergeIssueOutput = z.infer<
  typeof RecordPostMergeIssueOutputSchema
>;
