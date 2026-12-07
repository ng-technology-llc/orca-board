import type { RoleEffortLevel } from "@orca-board/charters";
import {
  AgentProviderSchema,
  type AgentProvider,
  type CapabilityName,
  type QuotaProvider,
  type RoleKind,
} from "@orca-board/contract";
import type { ModelAssignmentConfig, ProviderCommandConfig } from "./config-schema.ts";
import type { ServerConfig } from "./config.ts";

interface ProviderCapabilityRecord {
  readonly provider: AgentProvider;
  readonly role_agent_file: boolean;
  readonly single_run_permissions: boolean;
  readonly disable_telemetry: boolean;
  readonly status_reporting: boolean;
  readonly conversation_model_and_usage: boolean;
  readonly single_run_approval_hook: boolean;
  readonly effort_cli_flag: boolean;
}

type ProviderCapabilityKey = Exclude<keyof ProviderCapabilityRecord, "provider">;

/**
 * External-adapter capability table grounded in ADR 0020 and spike #108:
 * - agy honestly reports `disable_telemetry: false` (never blocks role spawning)
 *   and `single_run_approval_hook: false` (roles ask owner via `orca` CLI).
 * - codex is deferred to Segment 8 and lacks required Segment 7 capabilities.
 */
const PROVIDER_CAPABILITY_TABLE: Readonly<
  Record<AgentProvider, ProviderCapabilityRecord>
> = {
  claude_code: {
    provider: "claude_code",
    role_agent_file: true,
    single_run_permissions: true,
    disable_telemetry: true,
    status_reporting: true,
    conversation_model_and_usage: true,
    single_run_approval_hook: true,
    effort_cli_flag: true,
  },
  agy: {
    provider: "agy",
    role_agent_file: true,
    single_run_permissions: true,
    disable_telemetry: false,
    status_reporting: true,
    conversation_model_and_usage: true,
    single_run_approval_hook: false,
    effort_cli_flag: false,
  },
  codex: {
    provider: "codex",
    role_agent_file: false,
    single_run_permissions: false,
    disable_telemetry: false,
    status_reporting: false,
    conversation_model_and_usage: false,
    single_run_approval_hook: false,
    effort_cli_flag: false,
  },
  other: {
    provider: "other",
    role_agent_file: false,
    single_run_permissions: false,
    disable_telemetry: false,
    status_reporting: false,
    conversation_model_and_usage: false,
    single_run_approval_hook: false,
    effort_cli_flag: false,
  },
};

const STANDARD_ROLE_CAPABILITIES: readonly ProviderCapabilityKey[] = [
  "role_agent_file",
  "single_run_permissions",
  "status_reporting",
  "conversation_model_and_usage",
];

const ROLE_REQUIRED_CAPABILITIES: Readonly<
  Record<RoleKind, readonly ProviderCapabilityKey[]>
> = {
  liaison: STANDARD_ROLE_CAPABILITIES,
  planner: STANDARD_ROLE_CAPABILITIES,
  worker: STANDARD_ROLE_CAPABILITIES,
  verifier: STANDARD_ROLE_CAPABILITIES,
  auditor: STANDARD_ROLE_CAPABILITIES,
  plan_reviewer: STANDARD_ROLE_CAPABILITIES,
  diagnostician: STANDARD_ROLE_CAPABILITIES,
  panel_reviewer: STANDARD_ROLE_CAPABILITIES,
  panel_synthesizer: STANDARD_ROLE_CAPABILITIES,
};

export type RoleCapabilityCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly missingCapability: CapabilityName };

export function checkProviderCapabilitiesForRole(
  provider: AgentProvider,
  role: RoleKind,
): RoleCapabilityCheckResult {
  const caps = PROVIDER_CAPABILITY_TABLE[provider];
  for (const required of ROLE_REQUIRED_CAPABILITIES[role]) {
    if (!caps[required]) {
      return { ok: false, missingCapability: required };
    }
  }
  return { ok: true };
}

export interface ResolvedRoleModelConfig {
  readonly role: RoleKind;
  readonly provider: AgentProvider;
  readonly model: string;
  readonly effort: RoleEffortLevel | undefined;
  readonly maxConcurrent: number;
  readonly launchCommand: readonly string[];
  readonly quotaCommand: readonly string[] | null;
}

interface DefaultRoleEntry {
  readonly provider: "claude_code" | "agy";
  readonly model: string;
  readonly effort: RoleEffortLevel | undefined;
  readonly maxConcurrent: number;
}

/**
 * Starter model table from ADR 0009 (always overridden live by owner config).
 */
const DEFAULT_ROLE_MODEL_TABLE: Readonly<Record<RoleKind, DefaultRoleEntry>> = {
  liaison: { provider: "claude_code", model: "claude-opus-5-5", effort: "high", maxConcurrent: 1 },
  planner: { provider: "claude_code", model: "claude-opus-5-5", effort: "high", maxConcurrent: 1 },
  worker: { provider: "agy", model: "Gemini 4 Neon (High)", effort: undefined, maxConcurrent: 3 },
  verifier: { provider: "claude_code", model: "claude-opus-5-5", effort: "high", maxConcurrent: 1 },
  auditor: { provider: "agy", model: "Gemini 4 Carbon (High)", effort: undefined, maxConcurrent: 1 },
  plan_reviewer: { provider: "agy", model: "Gemini 4 Carbon (High)", effort: undefined, maxConcurrent: 1 },
  diagnostician: { provider: "claude_code", model: "claude-fable-5-2", effort: "high", maxConcurrent: 1 },
  panel_reviewer: { provider: "agy", model: "Gemini 4 Carbon (High)", effort: undefined, maxConcurrent: 3 },
  panel_synthesizer: { provider: "agy", model: "Gemini 4 Carbon (High)", effort: undefined, maxConcurrent: 1 },
};

const DEFAULT_PROVIDER_LAUNCH_COMMANDS: Readonly<Record<AgentProvider, readonly string[]>> = {
  claude_code: ["claude"],
  agy: ["agy"],
  codex: ["codex"],
  other: ["claude"],
};

function normalizeProviderAlias(raw: string): AgentProvider {
  const lower = raw.trim().toLowerCase();
  if (lower === "claude" || lower === "anthropic" || lower === "claude-code") {
    return "claude_code";
  }
  if (lower === "antigravity" || lower === "antigravity-cli") {
    return "agy";
  }
  const parsed = AgentProviderSchema.safeParse(lower);
  return parsed.success ? parsed.data : "other";
}

function getProviderSection(
  config: Pick<ServerConfig, "providers">,
  provider: AgentProvider,
): ProviderCommandConfig | undefined {
  if (provider === "claude_code") return config.providers.claude_code;
  if (provider === "agy") return config.providers.agy;
  if (provider === "codex") return config.providers.codex;
  return undefined;
}

export function listConfiguredRoleCapableProviders(
  config: Pick<ServerConfig, "providers">,
): readonly QuotaProvider[] {
  const candidates: readonly QuotaProvider[] = ["claude_code", "agy"];
  return candidates.filter((provider) => {
    const section = getProviderSection(config, provider);
    return section?.enabled !== false;
  });
}

function findRoleOverride(
  models: readonly ModelAssignmentConfig[],
  role: RoleKind,
): ModelAssignmentConfig | undefined {
  let matched: ModelAssignmentConfig | undefined;
  for (const entry of models) {
    if (entry.role === role) matched = entry;
  }
  return matched;
}

export function resolveLiveRoleModelConfig(
  role: RoleKind,
  config: Pick<ServerConfig, "models" | "providers">,
): ResolvedRoleModelConfig {
  const fallback = DEFAULT_ROLE_MODEL_TABLE[role];
  const override = findRoleOverride(config.models, role);
  const provider =
    override !== undefined ? normalizeProviderAlias(override.provider) : fallback.provider;
  const providerSection = getProviderSection(config, provider);
  const launchCommand =
    override?.command ??
    providerSection?.launch_command ??
    DEFAULT_PROVIDER_LAUNCH_COMMANDS[provider];
  const quotaCommand = providerSection?.quota_command ?? null;
  return {
    role,
    provider,
    model: override?.model ?? fallback.model,
    effort: override !== undefined ? override.effort : fallback.effort,
    maxConcurrent: override?.max_concurrent ?? fallback.maxConcurrent,
    launchCommand,
    quotaCommand,
  };
}

/**
 * Bidirectional cross-provider checker pairings from ADR 0009 and ADR 0020:
 * verifier <-> worker, and planner <-> plan_reviewer / auditor / panel_synthesizer.
 */
const CROSS_PROVIDER_PEER_ROLES: Readonly<Partial<Record<RoleKind, readonly RoleKind[]>>> = {
  verifier: ["worker"],
  worker: ["verifier"],
  plan_reviewer: ["planner"],
  auditor: ["planner"],
  panel_synthesizer: ["planner"],
  planner: ["plan_reviewer", "auditor", "panel_synthesizer"],
};

export function getCrossProviderPeerRoles(role: RoleKind): readonly RoleKind[] {
  return CROSS_PROVIDER_PEER_ROLES[role] ?? [];
}

/**
 * Normalizes model names into a canonical slug (spike #108: agy accepts
 * display labels like "Gemini 4 Neon (High)" on CLI but logs
 * "gemini-4-neon-high" in transcript.jsonl).
 */
export function normalizeModelSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[()]/gu, " ")
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/^-|-$/gu, "");
}

export function toContractModelName(raw: string): string {
  const normalized = normalizeModelSlug(raw);
  return normalized.length > 0 ? normalized.slice(0, 160) : "unknown-model";
}

function stripDateSuffix(slug: string): string {
  return slug.replace(/-\d{8}$/u, "");
}

const AGY_TIER_SUFFIX_PATTERN = /-(?:minimal|low|medium|high|max)$/u;

function stripAgyTierSuffix(slug: string): string {
  return slug.replace(AGY_TIER_SUFFIX_PATTERN, "");
}

export function doModelsMatch(
  provider: AgentProvider,
  expectedModel: string,
  actualModel: string,
  expectedEffort?: RoleEffortLevel,
): boolean {
  const exp = normalizeModelSlug(expectedModel);
  const act = normalizeModelSlug(actualModel);
  if (exp.length === 0 || act.length === 0) return false;
  if (provider === "agy") {
    if (AGY_TIER_SUFFIX_PATTERN.test(exp)) return exp === act;
    if (expectedEffort !== undefined) {
      return `${exp}-${expectedEffort.toLowerCase()}` === act;
    }
    return exp === act || stripAgyTierSuffix(act) === exp;
  }
  if (exp === act) return true;
  if (provider === "claude_code") {
    return stripDateSuffix(exp) === stripDateSuffix(act);
  }
  return false;
}
