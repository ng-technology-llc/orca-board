import { z } from "zod";
import {
  AgentIdSchema,
  IsoTimestampSchema,
  MachineCodeSchema,
  ProjectIdSchema,
  WorkGroupIdSchema,
} from "../shared/identifiers.ts";
import {
  AccountSlotSchema,
  CapabilityNameSchema,
  HubAlertIdSchema,
  IssueNumberSchema,
  ModelNameSchema,
  PanelReviewIdSchema,
} from "../shared/collaboration-identifiers.ts";
import { QuotaPoolKindSchema, QuotaProviderSchema } from "../roles/quota.ts";
import { AgentProviderSchema, RoleKindSchema } from "../shared/vocabulary.ts";

export const HUB_ALERT_KINDS = [
  "circuit_breaker_tripped",
  "model_verification_mismatch",
  "single_provider_fallback",
  "ai_account_unisolated",
  "capability_missing",
  "quota_exhausted",
  "panel_divergence_pending",
  "bypass_turns_detected",
  "audit_deviation",
  "concurrency_wait_prolonged",
  "work_group_stopped_for_owner",
  "work_group_escalated",
] as const;
export const HubAlertKindSchema = z.enum(HUB_ALERT_KINDS);
export type HubAlertKind = z.infer<typeof HubAlertKindSchema>;

export const HUB_ALERT_SEVERITIES = ["warning", "critical"] as const;
export const HubAlertSeveritySchema = z.enum(HUB_ALERT_SEVERITIES);
export type HubAlertSeverity = z.infer<typeof HubAlertSeveritySchema>;

export const CIRCUIT_BREAKER_REASONS = [
  "rework_limit",
  "wake_limit",
  "bypass_turn_limit",
  "stuck_after_restart",
  "token_budget_exceeded",
] as const;
export const CircuitBreakerReasonSchema = z.enum(CIRCUIT_BREAKER_REASONS);
export type CircuitBreakerReason = z.infer<typeof CircuitBreakerReasonSchema>;

const AlertBaseFields = {
  alertId: HubAlertIdSchema,
  severity: HubAlertSeveritySchema,
  projectId: ProjectIdSchema,
  workGroupId: WorkGroupIdSchema.nullable(),
  issueNumber: IssueNumberSchema.nullable(),
  agentId: AgentIdSchema.nullable(),
  createdAt: IsoTimestampSchema,
  resolvedAt: IsoTimestampSchema.nullable(),
} as const;

const CircuitBreakerTrippedAlertSchema = z.strictObject({
  ...AlertBaseFields,
  kind: z.literal("circuit_breaker_tripped"),
  params: z.strictObject({
    reason: CircuitBreakerReasonSchema,
    count: z.number().int().nonnegative(),
    limit: z.number().int().min(1),
  }),
});

const ModelVerificationMismatchAlertSchema = z.strictObject({
  ...AlertBaseFields,
  kind: z.literal("model_verification_mismatch"),
  params: z.strictObject({
    provider: AgentProviderSchema,
    expectedModel: ModelNameSchema,
    actualModel: ModelNameSchema,
    blacklistedAccountSlot: AccountSlotSchema.nullable(),
  }),
});

const SingleProviderFallbackAlertSchema = z.strictObject({
  ...AlertBaseFields,
  kind: z.literal("single_provider_fallback"),
  params: z.strictObject({
    provider: AgentProviderSchema,
    role: RoleKindSchema,
  }),
});

const AiAccountUnisolatedAlertSchema = z.strictObject({
  ...AlertBaseFields,
  kind: z.literal("ai_account_unisolated"),
  params: z.strictObject({
    machineCode: MachineCodeSchema,
    reason: z.enum(["no_admin_privilege", "isolation_check_failed"]),
  }),
});

const CapabilityMissingAlertSchema = z.strictObject({
  ...AlertBaseFields,
  kind: z.literal("capability_missing"),
  params: z.strictObject({
    provider: AgentProviderSchema,
    role: RoleKindSchema,
    missingCapability: CapabilityNameSchema,
  }),
});

const QuotaExhaustedAlertSchema = z.strictObject({
  ...AlertBaseFields,
  kind: z.literal("quota_exhausted"),
  params: z.strictObject({
    provider: QuotaProviderSchema,
    pool: QuotaPoolKindSchema.nullable(),
  }),
});

const PanelDivergencePendingAlertSchema = z.strictObject({
  ...AlertBaseFields,
  kind: z.literal("panel_divergence_pending"),
  params: z.strictObject({
    panelReviewId: PanelReviewIdSchema,
    divergenceCount: z.number().int().min(1),
  }),
});

const BypassTurnsDetectedAlertSchema = z.strictObject({
  ...AlertBaseFields,
  kind: z.literal("bypass_turns_detected"),
  params: z.strictObject({
    role: RoleKindSchema,
    bypassTurnCount: z.number().int().min(1),
    maxBypassTurnCount: z.number().int().min(1),
  }),
});

const AuditDeviationAlertSchema = z.strictObject({
  ...AlertBaseFields,
  kind: z.literal("audit_deviation"),
  params: z.strictObject({
    auditRound: z.number().int().min(1),
    rootCauseScope: z.enum(["code", "plan_or_issue"]),
  }),
});

const ConcurrencyWaitProlongedAlertSchema = z.strictObject({
  ...AlertBaseFields,
  kind: z.literal("concurrency_wait_prolonged"),
  params: z.strictObject({
    role: RoleKindSchema,
    reason: z.enum(["deferred_concurrency", "retiring_stop_pending"]),
    waitedMs: z.number().int().nonnegative(),
  }),
});

export const WORK_GROUP_STOPPED_FOR_OWNER_REASONS = [
  "alarm_stuck",
  "permanent_config_error",
  "token_budget_exceeded",
  "merge_failed",
  "external_unverified_merge",
  "owner_attention_required",
] as const;
export const WorkGroupStoppedForOwnerReasonSchema = z.enum(
  WORK_GROUP_STOPPED_FOR_OWNER_REASONS,
);
export type WorkGroupStoppedForOwnerReason = z.infer<
  typeof WorkGroupStoppedForOwnerReasonSchema
>;

export const WORK_GROUP_ESCALATED_REASONS = [
  "rework_limit",
  "scope_violation",
  "fast_track_escalated",
] as const;
export const WorkGroupEscalatedReasonSchema = z.enum(
  WORK_GROUP_ESCALATED_REASONS,
);
export type WorkGroupEscalatedReason = z.infer<
  typeof WorkGroupEscalatedReasonSchema
>;

const WorkGroupStoppedForOwnerAlertSchema = z.strictObject({
  ...AlertBaseFields,
  kind: z.literal("work_group_stopped_for_owner"),
  params: z.strictObject({
    reason: WorkGroupStoppedForOwnerReasonSchema,
  }),
});

const WorkGroupEscalatedAlertSchema = z.strictObject({
  ...AlertBaseFields,
  kind: z.literal("work_group_escalated"),
  params: z.strictObject({
    reason: WorkGroupEscalatedReasonSchema,
  }),
});

/**
 * Strongly typed hub alert discriminated union (ADR 0012 & ADR 0018):
 * every `params` payload is restricted to controlled enums, IDs, model names,
 * capability codes, or integers so paths, emails, and tokens cannot enter alerts.
 */
export const HubAlertSchema = z.discriminatedUnion("kind", [
  CircuitBreakerTrippedAlertSchema,
  ModelVerificationMismatchAlertSchema,
  SingleProviderFallbackAlertSchema,
  AiAccountUnisolatedAlertSchema,
  CapabilityMissingAlertSchema,
  QuotaExhaustedAlertSchema,
  PanelDivergencePendingAlertSchema,
  BypassTurnsDetectedAlertSchema,
  AuditDeviationAlertSchema,
  ConcurrencyWaitProlongedAlertSchema,
  WorkGroupStoppedForOwnerAlertSchema,
  WorkGroupEscalatedAlertSchema,
]);
export type HubAlert = z.infer<typeof HubAlertSchema>;
