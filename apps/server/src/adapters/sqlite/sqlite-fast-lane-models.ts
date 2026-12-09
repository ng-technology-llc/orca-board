import {
  IsoTimestampSchema,
  ProjectIdSchema,
  WorkGroupIdSchema,
  parseJson,
  type ProjectId,
  type WorkGroupId,
} from "@orca-board/contract";
import { z } from "zod";

export interface StoredFastLaneTask {
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly projectId: ProjectId;
  readonly allowedPaths: readonly string[];
  readonly pinnedVerifySha: string | null;
  readonly actionRetryCount: number;
  readonly actionNextRetryAt: string | null;
  readonly stuckStage: number;
  readonly startedAt: string;
  readonly updatedAt: string;
}

export interface UpsertFastLaneTaskInput {
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly projectId: ProjectId;
  readonly allowedPaths: readonly string[];
  readonly pinnedVerifySha?: string | null;
  readonly actionRetryCount?: number;
  readonly actionNextRetryAt?: string | null;
  readonly stuckStage?: number;
  readonly startedAt: string;
  readonly updatedAt: string;
}

export interface UpdateFastLaneTaskMetaInput {
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly pinnedVerifySha?: string | null;
  readonly actionRetryCount?: number;
  readonly actionNextRetryAt?: string | null;
  readonly stuckStage?: number;
  readonly updatedAt: string;
}

export interface StoredSealedAcceptanceTest {
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly path: string;
  readonly mode: string;
  readonly blobOid: string;
  readonly sha256: string;
  readonly sealedAt: string;
}

export interface SealedAcceptanceTestEntry {
  readonly path: string;
  readonly mode: string;
  readonly blobOid: string;
  readonly sha256: string;
}

export interface ReplaceSealedTestsInput {
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly entries: readonly SealedAcceptanceTestEntry[];
  readonly sealedAt: string;
}

export interface StoredFastLaneDecision {
  readonly decisionId: string;
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly kind: string;
  readonly actorRole: string;
  readonly commitSha: string | null;
  readonly verdict: string | null;
  readonly commentText: string | null;
  readonly createdAt: string;
}

export interface InsertFastLaneDecisionInput {
  readonly decisionId: string;
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly kind: string;
  readonly actorRole: string;
  readonly commitSha: string | null;
  readonly verdict: string | null;
  readonly commentText: string | null;
  readonly createdAt: string;
}

export const FastLaneTaskRowSchema = z.object({
  work_group_id: WorkGroupIdSchema,
  issue_number: z.number().int().min(1),
  project_id: ProjectIdSchema,
  allowed_paths_json: z.string(),
  pinned_verify_sha: z.string().nullable(),
  action_retry_count: z.number().int().nonnegative(),
  action_next_retry_at: IsoTimestampSchema.nullable(),
  stuck_stage: z.number().int().nonnegative(),
  started_at: IsoTimestampSchema,
  updated_at: IsoTimestampSchema,
});

export const SealedTestRowSchema = z.object({
  work_group_id: WorkGroupIdSchema,
  issue_number: z.number().int().min(1),
  path: z.string().min(1),
  mode: z.string().min(1),
  blob_oid: z.string().min(1),
  sha256: z.string().min(1),
  sealed_at: IsoTimestampSchema,
});

export const DecisionRowSchema = z.object({
  decision_id: z.string().min(1),
  work_group_id: WorkGroupIdSchema,
  issue_number: z.number().int().min(1),
  kind: z.string().min(1),
  actor_role: z.string().min(1),
  commit_sha: z.string().nullable(),
  verdict: z.string().nullable(),
  comment_text: z.string().nullable(),
  created_at: IsoTimestampSchema,
});

const StringArraySchema = z.array(z.string());
export const EarliestDueRowSchema = z.object({ due_at: IsoTimestampSchema.nullable() });
export const TokenSumRowSchema = z.object({ total: z.number().int().nonnegative() });

export function mapFastLaneTask(row: z.infer<typeof FastLaneTaskRowSchema>): StoredFastLaneTask {
  return {
    workGroupId: row.work_group_id,
    issueNumber: row.issue_number,
    projectId: row.project_id,
    allowedPaths: parseJson(row.allowed_paths_json, StringArraySchema),
    pinnedVerifySha: row.pinned_verify_sha,
    actionRetryCount: row.action_retry_count,
    actionNextRetryAt: row.action_next_retry_at,
    stuckStage: row.stuck_stage,
    startedAt: row.started_at,
    updatedAt: row.updated_at,
  };
}

export function mapSealedTest(row: z.infer<typeof SealedTestRowSchema>): StoredSealedAcceptanceTest {
  return {
    workGroupId: row.work_group_id,
    issueNumber: row.issue_number,
    path: row.path,
    mode: row.mode,
    blobOid: row.blob_oid,
    sha256: row.sha256,
    sealedAt: row.sealed_at,
  };
}

export function mapDecision(row: z.infer<typeof DecisionRowSchema>): StoredFastLaneDecision {
  return {
    decisionId: row.decision_id,
    workGroupId: row.work_group_id,
    issueNumber: row.issue_number,
    kind: row.kind,
    actorRole: row.actor_role,
    commitSha: row.commit_sha,
    verdict: row.verdict,
    commentText: row.comment_text,
    createdAt: row.created_at,
  };
}
