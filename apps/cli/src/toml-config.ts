import { parse as parseToml, TomlError } from "smol-toml";
import { z } from "zod";
import {
  CLI_DETAIL_I18N_KEYS,
  buildCliFailure,
  defaultCliTranslator,
  type CliFailure,
  type CliTranslator,
} from "./messages.ts";

const ServerConfigSectionSchema = z.strictObject({
  host: z.literal("127.0.0.1"),
  port: z.number().int().min(1).max(65535),
  one_time_code_ttl_seconds: z.number().int().min(1).max(300).optional(),
  activity_throttle_ms: z.number().int().min(0).max(10000).optional(),
  sse_heartbeat_seconds: z.number().int().min(1).max(120).optional(),
  sse_retention_max_events: z.number().int().min(10).max(100000).optional(),
  sse_retention_max_hours: z.number().int().min(1).max(168).optional(),
  crashed_agent_retention_hours: z.number().int().min(1).max(168).optional(),
  shutdown_grace_ms: z.number().int().min(100).max(30000).optional(),
});

export const CliMergedTomlSchema = z.strictObject({
  server: ServerConfigSectionSchema,
  herdr: z.record(z.string(), z.unknown()).optional(),
  logging: z.record(z.string(), z.unknown()).optional(),
  models: z.array(z.record(z.string(), z.unknown())).optional(),
  agents: z.record(z.string(), z.unknown()).optional(),
});

export const CliOverrideTomlSchema = z.strictObject({
  server: ServerConfigSectionSchema.partial().optional(),
  herdr: z.record(z.string(), z.unknown()).optional(),
  logging: z.record(z.string(), z.unknown()).optional(),
  models: z.array(z.record(z.string(), z.unknown())).optional(),
  agents: z.record(z.string(), z.unknown()).optional(),
});

export type CliMergedTomlConfig = z.infer<typeof CliMergedTomlSchema>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function mergeConfigRecords(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, val] of Object.entries(override)) {
    const existing = merged[key];
    merged[key] =
      isPlainRecord(existing) && isPlainRecord(val)
        ? mergeConfigRecords(existing, val)
        : val;
  }
  return merged;
}

function stripInlineComment(rawLine: string): string {
  let quote: "'" | '"' | null = null;
  let escaped = false;
  for (let i = 0; i < rawLine.length; i += 1) {
    const ch = rawLine[i];
    if (escaped) {
      escaped = false;
    } else if (ch === "\\" && quote === '"') {
      escaped = true;
    } else if (quote === null && (ch === '"' || ch === "'")) {
      quote = ch;
    } else if (quote !== null && ch === quote) {
      quote = null;
    } else if (quote === null && ch === "#") {
      return rawLine.slice(0, i);
    }
  }
  return rawLine;
}

function parseHeaderPath(trimmed: string): readonly string[] | null {
  if (trimmed.startsWith("[[") && trimmed.endsWith("]]")) {
    return trimmed
      .slice(2, -2)
      .split(".")
      .map((p) => p.trim());
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed
      .slice(1, -1)
      .split(".")
      .map((p) => p.trim());
  }
  return null;
}

export function findTomlFieldLine(
  tomlText: string,
  pathSegments: readonly PropertyKey[],
): number | null {
  const target = pathSegments.map(String).join(".");
  if (target.length === 0) {
    return 1;
  }
  let currentSection: readonly string[] = [];
  let sectionLine: number | null = null;
  const lines = tomlText.split(/\r?\n/u);

  for (let idx = 0; idx < lines.length; idx += 1) {
    const trimmed = stripInlineComment(lines[idx] ?? "").trim();
    if (trimmed.length === 0) {
      continue;
    }
    const header = parseHeaderPath(trimmed);
    if (header !== null) {
      currentSection = header;
      if (header.join(".") === target) {
        sectionLine = idx + 1;
      }
      continue;
    }
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) {
      continue;
    }
    const keyName = trimmed.slice(0, eqIdx).trim();
    const fullKey =
      currentSection.length > 0 ? `${currentSection.join(".")}.${keyName}` : keyName;
    if (fullKey === target) {
      return idx + 1;
    }
  }
  return sectionLine;
}

function localizedReasonAndHintForZodIssue(
  field: string,
  issue: z.core.$ZodIssue,
  translate: CliTranslator,
): { readonly reason: string; readonly hint: string } {
  if (field === "server.host") {
    return {
      reason: translate(CLI_DETAIL_I18N_KEYS.CONFIG_REASON_INVALID_HOST),
      hint: translate(CLI_DETAIL_I18N_KEYS.CONFIG_HINT_SERVER_HOST),
    };
  }
  if (field === "server.port") {
    return {
      reason: translate(CLI_DETAIL_I18N_KEYS.CONFIG_REASON_INVALID_PORT),
      hint: translate(CLI_DETAIL_I18N_KEYS.CONFIG_HINT_SERVER_PORT),
    };
  }
  if (issue.code === "unrecognized_keys") {
    const keys = issue.keys.join(", ");
    return {
      reason: translate(CLI_DETAIL_I18N_KEYS.CONFIG_REASON_UNRECOGNIZED_KEYS, { keys }),
      hint: translate(CLI_DETAIL_I18N_KEYS.CONFIG_HINT_UNRECOGNIZED_KEYS, { keys }),
    };
  }
  return {
    reason: translate(CLI_DETAIL_I18N_KEYS.CONFIG_REASON_SCHEMA_VALIDATION),
    hint: translate(CLI_DETAIL_I18N_KEYS.CONFIG_HINT_CHECK_DEFAULTS),
  };
}

export function buildConfigFailure(params: {
  readonly source: string;
  readonly line: number | null;
  readonly column?: number | null;
  readonly field: string;
  readonly reason: string;
  readonly hint: string;
  readonly translator?: CliTranslator;
}): CliFailure {
  return buildCliFailure({
    code: "INVALID_INPUT",
    params: {
      source: params.source,
      field: params.field,
      reason: params.reason,
      hint: params.hint,
      ...(params.line !== null ? { line: params.line } : {}),
      ...(params.column !== undefined && params.column !== null
        ? { column: params.column }
        : {}),
    },
    retryable: false,
    aiHint: "fix_input",
    detailKey:
      params.line !== null
        ? CLI_DETAIL_I18N_KEYS.INVALID_CONFIG
        : CLI_DETAIL_I18N_KEYS.INVALID_CONFIG_NO_LINE,
    ...(params.translator !== undefined ? { translator: params.translator } : {}),
  });
}

/**
 * Parses a TOML configuration layer without ever echoing raw source lines from
 * `TomlError.message` into stderr (prevents leaking sensitive file contents if
 * a malformed or non-TOML file is parsed).
 */
export function parseTomlLayer(
  source: string,
  tomlText: string,
  translator?: CliTranslator,
):
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | { readonly ok: false; readonly failure: CliFailure } {
  const translate = translator ?? defaultCliTranslator;
  try {
    return { ok: true, data: parseToml(tomlText) };
  } catch (err: unknown) {
    if (err instanceof TomlError) {
      return {
        ok: false,
        failure: buildConfigFailure({
          source,
          line: err.line,
          column: err.column,
          field: "toml",
          reason: translate(CLI_DETAIL_I18N_KEYS.CONFIG_REASON_TOML_SYNTAX, {
            line: err.line,
            column: err.column,
          }),
          hint: translate(CLI_DETAIL_I18N_KEYS.CONFIG_HINT_TOML_SYNTAX),
          ...(translator !== undefined ? { translator } : {}),
        }),
      };
    }
    return {
      ok: false,
      failure: buildConfigFailure({
        source,
        line: null,
        field: "toml",
        reason: translate(CLI_DETAIL_I18N_KEYS.CONFIG_REASON_TOML_PARSE_FAILED),
        hint: translate(CLI_DETAIL_I18N_KEYS.CONFIG_HINT_TOML_UTF8),
        ...(translator !== undefined ? { translator } : {}),
      }),
    };
  }
}

export function validateTomlSchema<T>(
  source: string,
  tomlText: string,
  rawData: Record<string, unknown>,
  schema: z.ZodType<T>,
  translator?: CliTranslator,
):
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly failure: CliFailure } {
  const translate = translator ?? defaultCliTranslator;
  const parsed = schema.safeParse(rawData);
  if (parsed.success) {
    return { ok: true, data: parsed.data };
  }
  const first = parsed.error.issues[0];
  if (first === undefined) {
    return {
      ok: false,
      failure: buildConfigFailure({
        source,
        line: null,
        field: "config",
        reason: translate(CLI_DETAIL_I18N_KEYS.CONFIG_REASON_SCHEMA_VALIDATION),
        hint: translate(CLI_DETAIL_I18N_KEYS.CONFIG_HINT_CHECK_DEFAULTS),
        ...(translator !== undefined ? { translator } : {}),
      }),
    };
  }
  const lookupPath =
    first.code === "unrecognized_keys" && first.keys[0] !== undefined
      ? [...first.path, first.keys[0]]
      : first.path;
  const joined = lookupPath.map(String).join(".");
  const field = joined.length > 0 ? joined : "config";
  const localized = localizedReasonAndHintForZodIssue(field, first, translate);
  return {
    ok: false,
    failure: buildConfigFailure({
      source,
      line: findTomlFieldLine(tomlText, lookupPath),
      field,
      reason: localized.reason,
      hint: localized.hint,
      ...(translator !== undefined ? { translator } : {}),
    }),
  };
}
