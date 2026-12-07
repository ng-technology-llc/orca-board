import { parse as parseToml, TomlError } from "smol-toml";
import { z } from "zod";
import {
  CLI_DETAIL_I18N_KEYS,
  buildCliFailure,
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

function hintForField(field: string, issue: z.core.$ZodIssue): string {
  if (field === "server.host") {
    return 'Set server.host = "127.0.0.1" (loopback only).';
  }
  if (field === "server.port") {
    return "Set server.port to an integer between 1 and 65535 (or set ORCA_PORT).";
  }
  if (issue.code === "unrecognized_keys") {
    return `Remove unknown keys (${issue.keys.join(", ")}) or check defaults.toml.`;
  }
  return "Check the expected type and range in defaults.toml.";
}

export function buildConfigFailure(params: {
  readonly source: string;
  readonly line: number | null;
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

export function parseTomlLayer(
  source: string,
  tomlText: string,
  translator?: CliTranslator,
):
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | { readonly ok: false; readonly failure: CliFailure } {
  try {
    return { ok: true, data: parseToml(tomlText) };
  } catch (err: unknown) {
    if (err instanceof TomlError) {
      return {
        ok: false,
        failure: buildConfigFailure({
          source,
          line: err.line,
          field: "toml",
          reason: err.message,
          hint: "Fix the TOML syntax error on the indicated line.",
          ...(translator !== undefined ? { translator } : {}),
        }),
      };
    }
    const reason = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      failure: buildConfigFailure({
        source,
        line: null,
        field: "toml",
        reason,
        hint: "Ensure the configuration file is valid UTF-8 TOML.",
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
        reason: "validation_failed",
        hint: "Check defaults.toml for valid fields.",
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
  return {
    ok: false,
    failure: buildConfigFailure({
      source,
      line: findTomlFieldLine(tomlText, lookupPath),
      field,
      reason: first.message,
      hint: hintForField(field, first),
      ...(translator !== undefined ? { translator } : {}),
    }),
  };
}
