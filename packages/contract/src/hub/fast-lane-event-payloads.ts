import { z } from "zod";
import { GitCommitShaSchema } from "../shared/collaboration-identifiers.ts";

export const FAST_LANE_NEW_TRIGGER_EVENTS = [
  "merge_gate_passed_awaiting_owner",
  "merge_gate_auto_approved",
  "merge_gate_blocked",
  "merge_gate_conflict_rework",
  "owner_merge_approved",
  "owner_merge_rejected",
  "merge_failed",
  "external_unverified_merge",
  "token_budget_exceeded",
] as const;
export type FastLaneNewTriggerEvent = (typeof FAST_LANE_NEW_TRIGGER_EVENTS)[number];

export const MERGE_GATE_BLOCK_REASONS = [
  "scope_violation",
  "protected_path",
  "max_files_exceeded",
  "ci_incomplete",
  "ci_failed",
  "acceptance_tests_tampered",
  "front_gate_unverified",
  "author_noreply_missing",
  "head_sha_mismatch",
  "pr_not_open",
] as const;
export const MergeGateBlockReasonSchema = z.enum(MERGE_GATE_BLOCK_REASONS);

export const MERGE_GATE_CONFLICT_REASONS = [
  "merge_conflict",
  "head_sha_drifted",
] as const;
export const MergeGateConflictReasonSchema = z.enum(MERGE_GATE_CONFLICT_REASONS);

export const OWNER_MERGE_REJECT_REASONS = [
  "requested_changes",
  "rejected_by_owner",
] as const;
export const OwnerMergeRejectReasonSchema = z.enum(OWNER_MERGE_REJECT_REASONS);

export const MERGE_FAILED_REASONS = [
  "branch_protection_rejected",
  "pr_closed",
  "permission_denied",
  "gate_recheck_failed",
  "transient_retries_exhausted",
  "unknown_rejection",
] as const;
export const MergeFailedReasonSchema = z.enum(MERGE_FAILED_REASONS);

export const EXTERNAL_UNVERIFIED_MERGE_REASONS = [
  "merged_outside_merging_state",
  "head_sha_mismatch",
] as const;
export const ExternalUnverifiedMergeReasonSchema = z.enum(
  EXTERNAL_UNVERIFIED_MERGE_REASONS,
);

const PrNumberSchema = z.number().int().min(1);

/**
 * Strict payload schemas for the 9 fast-lane hub trigger events (ADR 0023 §6, #266 3c④).
 * Every field is restricted to enums, IDs, commit SHAs, or integers so free text
 * or unknown fields can never be persisted into `hub_events.payload_json`.
 */
export const FAST_LANE_EVENT_PAYLOAD_SCHEMAS = {
  merge_gate_passed_awaiting_owner: z.strictObject({
    commitSha: GitCommitShaSchema,
    prNumber: PrNumberSchema,
  }),
  merge_gate_auto_approved: z.strictObject({
    commitSha: GitCommitShaSchema,
    prNumber: PrNumberSchema,
  }),
  merge_gate_blocked: z.strictObject({
    commitSha: GitCommitShaSchema,
    prNumber: PrNumberSchema,
    reason: MergeGateBlockReasonSchema,
  }),
  merge_gate_conflict_rework: z.strictObject({
    commitSha: GitCommitShaSchema,
    prNumber: PrNumberSchema,
    reason: MergeGateConflictReasonSchema,
  }),
  owner_merge_approved: z.strictObject({
    expectedCommitSha: GitCommitShaSchema,
    prNumber: PrNumberSchema,
    expectedStateEpoch: z.number().int().min(1).optional(),
  }),
  owner_merge_rejected: z.strictObject({
    expectedCommitSha: GitCommitShaSchema,
    prNumber: PrNumberSchema,
    reason: OwnerMergeRejectReasonSchema.optional(),
  }),
  merge_failed: z.strictObject({
    commitSha: GitCommitShaSchema,
    prNumber: PrNumberSchema,
    reason: MergeFailedReasonSchema,
    httpStatus: z.number().int().min(100).max(599).optional(),
  }),
  external_unverified_merge: z.strictObject({
    prNumber: PrNumberSchema,
    observedHeadSha: GitCommitShaSchema,
    expectedCommitSha: GitCommitShaSchema.nullable().optional(),
    reason: ExternalUnverifiedMergeReasonSchema,
  }),
  token_budget_exceeded: z.strictObject({
    usedTokens: z.number().int().nonnegative(),
    budgetLimitTokens: z.number().int().min(1),
  }),
} as const satisfies Readonly<Record<FastLaneNewTriggerEvent, z.ZodType>>;

const SCHEMA_BY_EVENT = new Map<string, z.ZodType>(
  Object.entries(FAST_LANE_EVENT_PAYLOAD_SCHEMAS),
);

export type HubEventPayloadValidationResult =
  | { readonly ok: true; readonly payload: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly reason: string };

/**
 * Validates `payload` against the strict schema when `triggerEvent` is one of
 * the 9 fast-lane events; leaves existing full-track events unchanged.
 */
export function validateHubEventPayload(
  triggerEvent: string,
  payload: Readonly<Record<string, unknown>>,
): HubEventPayloadValidationResult {
  const schema = SCHEMA_BY_EVENT.get(triggerEvent);
  if (schema === undefined) return { ok: true, payload };
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    return {
      ok: false,
      reason: parsed.error.issues
        .map((i) => {
          const path = i.path.join(".");
          return `${path.length > 0 ? path : "root"}: ${i.message}`;
        })
        .join("; "),
    };
  }
  return { ok: true, payload };
}
