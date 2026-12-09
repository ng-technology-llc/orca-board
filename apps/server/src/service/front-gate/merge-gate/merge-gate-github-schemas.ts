import { z } from "zod";

export const PullResponseSchema = z.object({
  head: z.object({ sha: z.string().min(1) }),
  base: z.object({ sha: z.string().min(1) }),
  commits: z.number().int().nonnegative(),
  changed_files: z.number().int().nonnegative(),
  merged: z.boolean().optional(),
  state: z.string().min(1).optional(),
});

const CommitItemSchema = z.object({
  sha: z.string().min(1),
});

export const CommitListSchema = z.array(CommitItemSchema);

const PrFileItemSchema = z.object({
  filename: z.string().min(1),
  status: z.string().min(1).optional(),
  previous_filename: z.string().min(1).optional(),
});

export const PrFileListSchema = z.array(PrFileItemSchema);

export const CompareResponseSchema = z.object({
  total_commits: z.number().int().nonnegative(),
  commits: z.array(CommitItemSchema),
  files: z.array(PrFileItemSchema).optional(),
});

const CheckRunItemSchema = z.object({
  name: z.string().min(1),
  head_sha: z.string().min(1),
  status: z.string().min(1),
  conclusion: z.string().nullable(),
  check_suite: z.object({ id: z.number().int() }).nullable().optional(),
});

export const CheckRunsPageSchema = z.object({
  total_count: z.number().int().nonnegative(),
  check_runs: z.array(CheckRunItemSchema),
});

const WorkflowRunItemSchema = z.object({
  head_sha: z.string().min(1),
  event: z.string().min(1),
  check_suite_id: z.number().int(),
});

export const WorkflowRunsPageSchema = z.object({
  total_count: z.number().int().nonnegative(),
  workflow_runs: z.array(WorkflowRunItemSchema),
});

export const GitCommitResponseSchema = z.object({
  sha: z.string().min(1),
  tree: z.object({ sha: z.string().min(1) }),
});

const GitTreeEntrySchema = z.object({
  path: z.string().min(1),
  mode: z.string().min(1),
  type: z.string().min(1),
  sha: z.string().min(1),
});

export const GitTreeResponseSchema = z.object({
  sha: z.string().min(1),
  tree: z.array(GitTreeEntrySchema),
  truncated: z.boolean().optional(),
});

export const GitBlobResponseSchema = z.object({
  sha: z.string().min(1),
  encoding: z.string().min(1),
  content: z.string(),
});

export type PullSummary = z.infer<typeof PullResponseSchema>;
export type CommitSummary = z.infer<typeof CommitItemSchema>;
export type PrFileSummary = z.infer<typeof PrFileItemSchema>;
export type CheckRunSummary = z.infer<typeof CheckRunItemSchema>;
export type WorkflowRunSummary = z.infer<typeof WorkflowRunItemSchema>;
export type GitTreeEntry = z.infer<typeof GitTreeEntrySchema>;
export type GitBlobPayload = z.infer<typeof GitBlobResponseSchema>;
