import {
  AgentsSectionSchema,
  HerdrSectionSchema,
  LoggingSectionSchema,
  ModelAssignmentSchema,
  ServerSectionSchema,
  findTomlPathLine,
  mergeConfigRecords as mergeRawConfigObjects,
  refineSharedHerdrSection,
  type KnownCommandRule,
  type ModelAssignmentConfig,
} from "@orca-board/host-runtime";
import { z } from "zod";

export {
  findTomlPathLine,
  mergeRawConfigObjects,
  type KnownCommandRule,
  type ModelAssignmentConfig,
};

const ProviderCommandConfigSchema = z.strictObject({
  enabled: z.boolean().optional(),
  launch_command: z.array(z.string().min(1).max(200)).min(1).max(24).optional(),
  quota_command: z.array(z.string().min(1).max(200)).min(1).max(24).optional(),
});
export type ProviderCommandConfig = z.infer<typeof ProviderCommandConfigSchema>;

const ProvidersSectionSchema = z.strictObject({
  claude_code: ProviderCommandConfigSchema.optional(),
  agy: ProviderCommandConfigSchema.optional(),
  codex: ProviderCommandConfigSchema.optional(),
});

const IsolationSectionSchema = z.strictObject({
  ai_account_machine: z.string().min(1).max(120).optional(),
});

const MergeGateRequiredCheckSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  event: z.string().trim().min(1).max(100),
});
export type MergeGateRequiredCheck = z.infer<typeof MergeGateRequiredCheckSchema>;

export const HubSectionSchema = z.strictObject({
  stuck_alarm_minutes: z.number().int().min(1).max(1440),
  max_wakes_per_role: z.number().int().min(1).max(1000),
  role_timeout_minutes: z.number().int().min(1).max(2880),
  max_bypass_turns_per_role: z.number().int().min(1).max(100),
  max_rework_rounds: z.number().int().min(1).max(20),
  max_fast_track_rework_rounds: z.number().int().min(1).max(10),
  max_audit_rounds: z.number().int().min(1).max(10),
  reconcile_timeout_ms: z.number().int().min(1000).max(120000),
  concurrency_wait_warn_ms: z.number().int().min(1000).max(86400000),
  budget_limit_tokens: z.number().int().min(1).max(100_000_000),
  fast_track_max_files: z.number().int().min(1).max(20),
  max_merge_transient_retries: z.number().int().min(1).max(20),
  max_inspect_transient_retries: z.number().int().min(1).max(20),
  auto_merge_enabled: z.boolean(),
  merge_gate_required_checks: z.array(MergeGateRequiredCheckSchema).min(1).max(50),
});
export type HubSectionConfig = z.infer<typeof HubSectionSchema>;

const FrontGateSectionSchema = z.strictObject({
  gitleaks_bin: z.string().min(1).max(512),
  git_bin: z.string().min(1).max(512),
  gh_bin: z.string().min(1).max(512),
  private_gitleaks_config: z.string().min(1).max(1024).optional(),
  default_gitleaks_config: z.string().min(1).max(1024).optional(),
  allowed_git_author_email: z.string().min(1).max(256).optional(),
  owner_quote_prose_threshold_units: z.number().int().min(6).max(500),
  owner_quote_unstripped_threshold_units: z.number().int().min(10).max(1000),
  owner_quote_shingle_k: z.number().int().min(3).max(20),
  owner_quote_max_gap_tokens: z.number().int().min(0).max(20),
  max_binary_file_bytes: z.number().int().min(1024).max(50 * 1024 * 1024),
  max_single_file_bytes: z.number().int().min(4096).max(50 * 1024 * 1024),
  max_total_diff_bytes: z.number().int().min(4096).max(100 * 1024 * 1024),
  max_push_commits: z.number().int().min(1).max(2000),
  protected_branches: z.array(z.string().min(1).max(200)).max(50),
  tailscale_hostnames: z.array(z.string().min(1).max(256)).max(100),
  owner_emails: z.array(z.string().min(3).max(256)).max(50),
  memos_url: z.string().min(1).max(512).optional(),
});

export const RawConfigSchema = z
  .strictObject({
    server: ServerSectionSchema,
    herdr: HerdrSectionSchema,
    logging: LoggingSectionSchema,
    hub: HubSectionSchema,
    front_gate: FrontGateSectionSchema,
    models: z.array(ModelAssignmentSchema).optional(),
    providers: ProvidersSectionSchema.optional(),
    isolation: IsolationSectionSchema.optional(),
    agents: AgentsSectionSchema.optional(),
  })
  .superRefine(refineSharedHerdrSection);

export type RawConfig = z.infer<typeof RawConfigSchema>;

export const PartialOverrideConfigSchema = z.strictObject({
  server: ServerSectionSchema.partial().optional(),
  herdr: HerdrSectionSchema.partial().optional(),
  logging: LoggingSectionSchema.partial().optional(),
  hub: HubSectionSchema.partial().optional(),
  front_gate: FrontGateSectionSchema.partial().optional(),
  models: z.array(ModelAssignmentSchema).optional(),
  providers: ProvidersSectionSchema.partial().optional(),
  isolation: IsolationSectionSchema.partial().optional(),
  agents: AgentsSectionSchema.partial().optional(),
});
