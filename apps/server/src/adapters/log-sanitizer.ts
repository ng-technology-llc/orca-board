import { homedir, hostname } from "node:os";

export interface SanitizerContext {
  readonly homeDir: string;
  readonly hostName: string;
  readonly extraSecrets?: readonly string[];
}

const MAX_FIELD_STRING_LEN = 1024;
const MAX_OBJECT_DEPTH = 4;

/**
 * Keys whose values must never enter logs under ADR 0013 (status descriptions
 * and credentials).
 */
const OMITTED_LOG_KEYS: ReadonlySet<string> = new Set([
  "activity",
  "statusmsg",
  "status_msg",
  "statusmessage",
  "authorization",
  "token",
  "bearertoken",
  "bearer_token",
  "code",
  "onetimecode",
  "one_time_code",
  "password",
  "secret",
  "apikey",
  "api_key",
  "cookie",
]);

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}/giu,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/gu,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/gu,
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/gu,
  /\borca_[A-Za-z0-9._~+/-]{16,}\b/gu,
  /([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)([^/\s@]+)(@)/giu,
  /([?&](?:token|key|sig|signature|secret|password|auth)=)([^&\s]+)/giu,
];

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function replaceLiteral(text: string, target: string, replacement: string): string {
  if (target.length === 0) {
    return text;
  }
  return text.split(target).join(replacement);
}

function scrubHomeVariants(text: string, homeDir: string): string {
  if (homeDir.length <= 1) {
    return text;
  }
  const normalized = homeDir.replace(/[\\/]+$/u, "");
  if (normalized.length <= 1) {
    return text;
  }
  let out = replaceLiteral(text, `file://${normalized}`, "file://~");
  out = replaceLiteral(out, normalized, "~");
  const backslashVariant = normalized.replaceAll("/", "\\");
  if (backslashVariant !== normalized) {
    out = replaceLiteral(out, backslashVariant, "~");
  }
  return out;
}

function scrubHostname(text: string, hostName: string): string {
  const trimmed = hostName.trim();
  if (trimmed.length < 4) {
    return text;
  }
  const lower = trimmed.toLowerCase();
  if (lower === "localhost" || lower === "127.0.0.1") {
    return text;
  }
  const pattern = new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(trimmed)}(?![A-Za-z0-9_-])`, "giu");
  return text.replace(pattern, "m1");
}

function scrubSecrets(text: string, extraSecrets?: readonly string[]): string {
  let out = text;
  if (out.includes("-----BEGIN ") && out.includes(" PRIVATE KEY-----")) {
    return "[redacted-private-key]";
  }
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match, g1?: string, g2?: string, g3?: string) => {
      if (g1 !== undefined && g3 !== undefined) {
        return `${g1}[redacted]${g3}`;
      }
      if (g1 !== undefined && g2 !== undefined) {
        return `${g1}[redacted]`;
      }
      if (match.toLowerCase().startsWith("bearer ")) {
        return "Bearer [redacted]";
      }
      return "[redacted]";
    });
  }
  if (extraSecrets !== undefined) {
    for (const secret of extraSecrets) {
      if (secret.length >= 8) {
        out = replaceLiteral(out, secret, "[redacted]");
      }
    }
  }
  return out;
}

export function sanitizeLogString(
  raw: string,
  context: SanitizerContext,
): string {
  let out = scrubSecrets(raw, context.extraSecrets);
  out = scrubHomeVariants(out, context.homeDir);
  out = scrubHostname(out, context.hostName);
  if (out.length > MAX_FIELD_STRING_LEN) {
    const head = out.slice(0, 480);
    const tail = out.slice(-480);
    return `${head} ...[truncated]... ${tail}`;
  }
  return out;
}

function sanitizeErrorObject(
  err: Error,
  context: SanitizerContext,
  depth: number,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    name: sanitizeLogString(err.name, context),
    message: sanitizeLogString(err.message, context),
  };
  if ("code" in err && (typeof err.code === "string" || typeof err.code === "number")) {
    out["code"] = typeof err.code === "string"
      ? sanitizeLogString(err.code, context)
      : err.code;
  }
  if (err.stack !== undefined) {
    out["stack"] = sanitizeLogString(err.stack, context);
  }
  if (depth < 2 && err.cause instanceof Error) {
    out["cause"] = sanitizeErrorObject(err.cause, context, depth + 1);
  }
  return out;
}

function sanitizeValue(
  value: unknown,
  context: SanitizerContext,
  depth: number,
): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    return sanitizeLogString(value, context);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (value instanceof Error) {
    return sanitizeErrorObject(value, context, depth);
  }
  if (depth >= MAX_OBJECT_DEPTH) {
    return "[max-depth]";
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeValue(item, context, depth + 1));
  }
  if (typeof value === "object") {
    const clean: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (OMITTED_LOG_KEYS.has(key.toLowerCase())) {
        clean[key] = "[omitted]";
      } else {
        clean[key] = sanitizeValue(item, context, depth + 1);
      }
    }
    return clean;
  }
  return "[unsupported]";
}

export function createDefaultSanitizerContext(
  overrides?: Partial<SanitizerContext>,
): SanitizerContext {
  return {
    homeDir: overrides?.homeDir ?? homedir(),
    hostName: overrides?.hostName ?? hostname(),
    ...(overrides?.extraSecrets !== undefined
      ? { extraSecrets: overrides.extraSecrets }
      : {}),
  };
}

export function sanitizeLogFields(
  fields: Readonly<Record<string, unknown>>,
  context: SanitizerContext,
): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (OMITTED_LOG_KEYS.has(key.toLowerCase())) {
      clean[key] = "[omitted]";
    } else {
      clean[key] = sanitizeValue(value, context, 0);
    }
  }
  return clean;
}
