import { AgentProviderSchema, RoleKindSchema } from "@orca-board/contract";
import { z } from "zod";

const RoleEffortSchema = z.enum(["low", "medium", "high", "max"]);

const ModelAssignmentSchema = z.strictObject({
  role: RoleKindSchema,
  provider: z.string().min(1).max(80),
  model: z.string().min(1).max(160),
  effort: RoleEffortSchema.optional(),
  command: z.array(z.string().min(1).max(200)).min(1).max(24).optional(),
  max_concurrent: z.number().int().min(1).max(20).optional(),
});
export type ModelAssignmentConfig = z.infer<typeof ModelAssignmentSchema>;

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

const KnownCommandRuleSchema = z.strictObject({
  provider: AgentProviderSchema,
  names: z.array(z.string().min(1).max(120)).min(1),
  argv_patterns: z.array(z.string().min(1).max(200)).optional(),
});
export type KnownCommandRule = z.infer<typeof KnownCommandRuleSchema>;

const ServerSectionSchema = z.strictObject({
  host: z.literal("127.0.0.1"),
  port: z.number().int().min(0).max(65535),
  one_time_code_ttl_seconds: z.number().int().min(1).max(300),
  activity_throttle_ms: z.number().int().min(0).max(10000),
  sse_heartbeat_seconds: z.number().int().min(1).max(120),
  sse_retention_max_events: z.number().int().min(10).max(100000),
  sse_retention_max_hours: z.number().int().min(1).max(168),
  crashed_agent_retention_hours: z.number().int().min(1).max(168),
  shutdown_grace_ms: z.number().int().min(100).max(30000),
});

const HerdrSectionSchema = z.strictObject({
  bin: z.string().min(1).max(512),
  reconnect_initial_ms: z.number().int().min(50).max(60000),
  reconnect_max_ms: z.number().int().min(100).max(300000),
  heartbeat_timeout_ms: z.number().int().min(1000).max(300000),
  machine_poll_interval_ms: z.number().int().min(200).max(300000),
  remote_exec_timeout_seconds: z.number().int().min(1).max(60),
  project_cache_ttl_ms: z.number().int().min(1000).max(3600000),
});

const LoggingSectionSchema = z.strictObject({
  max_diagnostic_file_bytes: z.number().int().min(4096).max(104857600),
  max_diagnostic_files: z.number().int().min(1).max(50),
  max_operation_file_bytes: z.number().int().min(4096).max(104857600),
  max_operation_files: z.number().int().min(1).max(50),
  max_usage_file_bytes: z.number().int().min(4096).max(104857600),
  max_usage_files: z.number().int().min(1).max(50),
  ring_buffer_size: z.number().int().min(10).max(5000),
});

const AgentsSectionSchema = z.strictObject({
  known_commands: z.array(KnownCommandRuleSchema).optional(),
});

const HubSectionSchema = z.strictObject({
  stuck_alarm_minutes: z.number().int().min(1).max(1440),
  max_wakes_per_role: z.number().int().min(1).max(1000),
  role_timeout_minutes: z.number().int().min(1).max(2880),
  max_bypass_turns_per_role: z.number().int().min(1).max(100),
  max_rework_rounds: z.number().int().min(1).max(20),
  max_fast_track_rework_rounds: z.number().int().min(1).max(10),
  max_audit_rounds: z.number().int().min(1).max(10),
  reconcile_timeout_ms: z.number().int().min(1000).max(120000),
  auto_merge_enabled: z.boolean().default(false),
  default_token_budget: z.number().int().min(1000).max(50_000_000).default(2_000_000),
  fast_track_max_files: z.number().int().min(1).max(20).default(3),
  cache_read_token_weight_bps: z.number().int().min(0).max(10_000).default(500),
});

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
  .superRefine((cfg, ctx) => {
    if (cfg.herdr.reconnect_max_ms < cfg.herdr.reconnect_initial_ms) {
      ctx.addIssue({
        code: "custom",
        path: ["herdr", "reconnect_max_ms"],
        message: "reconnect_max_ms must be >= reconnect_initial_ms",
      });
    }
  });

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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function mergeRawConfigObjects(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, overrideValue] of Object.entries(override)) {
    const baseValue = result[key];
    if (isPlainRecord(baseValue) && isPlainRecord(overrideValue)) {
      result[key] = mergeRawConfigObjects(baseValue, overrideValue);
    } else {
      result[key] = overrideValue;
    }
  }
  return result;
}

function stripTomlComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inDouble) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === "#" && !inSingle && !inDouble) {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTableHeader(trimmed: string): {
  readonly isArrayTable: boolean;
  readonly path: readonly string[];
} | null {
  if (trimmed.startsWith("[[") && trimmed.endsWith("]]")) {
    const inner = trimmed.slice(2, -2).trim();
    return {
      isArrayTable: true,
      path: inner.split(".").map((part) => part.trim()),
    };
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    return {
      isArrayTable: false,
      path: inner.split(".").map((part) => part.trim()),
    };
  }
  return null;
}

function matchesSectionPath(
  sectionPath: readonly string[],
  targetPath: readonly string[],
): boolean {
  if (sectionPath.length !== targetPath.length) {
    return false;
  }
  return sectionPath.every((seg, idx) => seg === targetPath[idx]);
}

function normalizePathTokens(path: readonly PropertyKey[]): readonly string[] {
  return path.map((segment) => String(segment));
}

function readAssignmentKey(trimmed: string): string | null {
  const eqIdx = trimmed.indexOf("=");
  if (eqIdx <= 0) {
    return null;
  }
  return trimmed.slice(0, eqIdx).trim();
}

function isTargetPathMatch(
  sectionPath: readonly string[],
  arrayIndex: number | null,
  key: string,
  target: readonly string[],
): boolean {
  const fullPath = arrayIndex === null ? [...sectionPath, key] : [...sectionPath, String(arrayIndex), key];
  if (matchesSectionPath(fullPath, target)) return true;
  return target.length > 0 && fullPath.length > target.length && matchesSectionPath(fullPath.slice(0, target.length), target);
}

interface TomlScanState {
  currentSection: readonly string[];
  currentArrayIndex: number | null;
  sectionMatchLine: number | null;
  readonly arrayCounters: Map<string, number>;
}

function applyTableHeader(
  header: { readonly isArrayTable: boolean; readonly path: readonly string[] },
  lineNumber: number,
  target: readonly string[],
  state: TomlScanState,
): void {
  state.currentSection = header.path;
  if (header.isArrayTable) {
    const key = header.path.join(".");
    const nextIdx = (state.arrayCounters.get(key) ?? -1) + 1;
    state.arrayCounters.set(key, nextIdx);
    state.currentArrayIndex = nextIdx;
  } else {
    state.currentArrayIndex = null;
  }
  if (matchesSectionPath(state.currentSection, target)) {
    state.sectionMatchLine = lineNumber;
  }
}

/**
 * Locates the 1-based line number of a config field path inside a TOML source
 * string so Zod validation errors can point directly to the offending line.
 */
export function findTomlPathLine(
  tomlText: string,
  path: readonly PropertyKey[],
): number | null {
  const target = normalizePathTokens(path);
  if (target.length === 0) {
    return 1;
  }
  const lines = tomlText.split(/\r?\n/u);
  const state: TomlScanState = {
    currentSection: [],
    currentArrayIndex: null,
    sectionMatchLine: null,
    arrayCounters: new Map<string, number>(),
  };

  for (let i = 0; i < lines.length; i += 1) {
    const lineNumber = i + 1;
    const trimmed = stripTomlComment(lines[i] ?? "").trim();
    if (trimmed.length === 0) {
      continue;
    }
    const header = parseTableHeader(trimmed);
    if (header !== null) {
      applyTableHeader(header, lineNumber, target, state);
      continue;
    }
    const assignKey = readAssignmentKey(trimmed);
    if (
      assignKey !== null &&
      isTargetPathMatch(
        state.currentSection,
        state.currentArrayIndex,
        assignKey,
        target,
      )
    ) {
      return lineNumber;
    }
  }
  return state.sectionMatchLine;
}
