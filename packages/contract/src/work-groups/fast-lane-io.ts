import { z } from "zod";
import { ProjectIdSchema, WorkGroupIdSchema } from "../shared/identifiers.ts";
import {
  GitCommitShaSchema,
  IssueNumberSchema,
  SafeSummaryTextSchema,
  SanitizedRepoRelativePathSchema,
} from "../shared/collaboration-identifiers.ts";
import { SubTaskStateSchema, WorkGroupStateSchema } from "./work-groups.ts";

const ConcreteAllowedPathSchema = SanitizedRepoRelativePathSchema.refine(
  (value) => !value.includes("]") && !value.includes("{") && !value.includes("}"),
  "allowedPaths must contain concrete repo-relative file paths without wildcards",
);

export const StartFastLaneInputSchema = z.strictObject({
  projectId: ProjectIdSchema,
  issueNumber: IssueNumberSchema,
  allowedPaths: z.array(ConcreteAllowedPathSchema).min(1).max(20),
});
export type StartFastLaneInput = z.infer<typeof StartFastLaneInputSchema>;

export const StartFastLaneOutputSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
  projectId: ProjectIdSchema,
  issueNumber: IssueNumberSchema,
  track: z.literal("fast_track"),
  workGroupState: WorkGroupStateSchema,
  subTaskState: SubTaskStateSchema,
  scopeLockAcquired: z.boolean(),
  queuedBehindWorkGroupIds: z.array(WorkGroupIdSchema).max(50),
});
export type StartFastLaneOutput = z.infer<typeof StartFastLaneOutputSchema>;

export const MERGE_DECISIONS = ["approve", "reject"] as const;
export const MergeDecisionSchema = z.enum(MERGE_DECISIONS);
export type MergeDecision = z.infer<typeof MergeDecisionSchema>;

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
  decision: MergeDecisionSchema,
  expectedCommitSha: GitCommitShaSchema,
  resultingSubTaskState: SubTaskStateSchema,
  resultingWorkGroupState: WorkGroupStateSchema,
});
export type DecideMergeOutput = z.infer<typeof DecideMergeOutputSchema>;
