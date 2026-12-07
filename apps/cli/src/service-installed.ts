import { parse as parseToml } from "smol-toml";
import { z } from "zod";
import { DEFAULT_PORT, LOOPBACK_HOST, deriveIsolatedPort, resolveCliPaths } from "./paths.ts";
import type { ServiceOpContext } from "./service-types.ts";

export interface InstalledServiceRuntime {
  readonly installed: boolean;
  readonly recordedEnvFile: string | null;
  readonly port: number;
  readonly baseUrl: string;
  readonly logDir: string;
}

type SystemdServiceDirective =
  | { readonly kind: "env_file"; readonly path: string }
  | { readonly kind: "env_inline"; readonly raw: string };

function parseSingleServiceDirective(trimmed: string): SystemdServiceDirective | null {
  if (trimmed.startsWith("EnvironmentFile=")) {
    let rawPath = trimmed.slice("EnvironmentFile=".length).trim();
    if (rawPath.startsWith("-")) rawPath = rawPath.slice(1).trim();
    return { kind: "env_file", path: rawPath.replaceAll("%%", "%") };
  }
  if (trimmed.startsWith("Environment=")) {
    return { kind: "env_inline", raw: trimmed.slice("Environment=".length).trim() };
  }
  return null;
}

function parseSystemdServiceDirectives(unitText: string): readonly SystemdServiceDirective[] {
  const directives: SystemdServiceDirective[] = [];
  let inServiceSection = false;
  for (const rawLine of unitText.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#") || trimmed.startsWith(";")) continue;
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      inServiceSection = trimmed === "[Service]";
      continue;
    }
    if (!inServiceSection) continue;
    const directive = parseSingleServiceDirective(trimmed);
    if (directive !== null) directives.push(directive);
  }
  return directives;
}

export function parseSystemdUnitEnvironmentFile(unitText: string): string | null {
  const directives = parseSystemdServiceDirectives(unitText);
  let lastPath: string | null = null;
  for (const item of directives) {
    if (item.kind === "env_file") {
      lastPath = item.path.length > 0 ? item.path : null;
    }
  }
  return lastPath;
}

function unescapeSystemdEnvValue(raw: string): string {
  const unquoted =
    raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
  return unquoted
    .replaceAll("\\n", "\n")
    .replaceAll("\\r", "\r")
    .replaceAll('\\"', '"')
    .replaceAll("\\\\", "\\");
}

export function parseSystemdEnvFile(envText: string): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const rawLine of envText.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    if (key.length > 0) out[key] = unescapeSystemdEnvValue(trimmed.slice(eqIdx + 1).trim());
  }
  return out;
}

function consumeQuotedToken(raw: string, start: number): { readonly token: string; readonly nextIdx: number } {
  const quote = raw[start];
  let out = "";
  let idx = start + 1;
  while (idx < raw.length) {
    const ch = raw[idx];
    if (ch === "\\" && quote === '"' && idx + 1 < raw.length) {
      const next = raw[idx + 1];
      out += next === "n" ? "\n" : next === "r" ? "\r" : (next ?? "");
      idx += 2;
      continue;
    }
    if (ch === quote) return { token: out, nextIdx: idx + 1 };
    out += ch ?? "";
    idx += 1;
  }
  return { token: out, nextIdx: idx };
}

function consumeUnquotedToken(raw: string, start: number): { readonly token: string; readonly nextIdx: number } {
  let out = "";
  let idx = start;
  while (idx < raw.length && !/\s/u.test(raw[idx] ?? "")) {
    const ch = raw[idx];
    if (ch === "\\" && idx + 1 < raw.length) {
      out += raw[idx + 1] ?? "";
      idx += 2;
      continue;
    }
    out += ch ?? "";
    idx += 1;
  }
  return { token: out, nextIdx: idx };
}

export function parseSystemdInlineEnvironment(raw: string): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  let idx = 0;
  while (idx < raw.length) {
    while (idx < raw.length && /\s/u.test(raw[idx] ?? "")) idx += 1;
    if (idx >= raw.length) break;
    const ch = raw[idx];
    const consumed = ch === '"' || ch === "'" ? consumeQuotedToken(raw, idx) : consumeUnquotedToken(raw, idx);
    idx = consumed.nextIdx;
    const eqIdx = consumed.token.indexOf("=");
    if (eqIdx > 0) {
      const key = consumed.token.slice(0, eqIdx).trim();
      const val = consumed.token.slice(eqIdx + 1).replaceAll("%%", "%");
      if (key.length > 0) out[key] = val;
    }
  }
  return out;
}

function unescapeXml(value: string): string {
  return value
    .replaceAll("&apos;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

export function parseLaunchdPlistEnvironment(plistText: string): Readonly<Record<string, string>> {
  const sectionMatch = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/u.exec(plistText);
  const body = sectionMatch?.[1];
  if (body === undefined) return {};
  const out: Record<string, string> = {};
  const pairRe = /<key>([\s\S]*?)<\/key>\s*<string>([\s\S]*?)<\/string>/gu;
  for (const match of body.matchAll(pairRe)) {
    const rawKey = match[1];
    const rawVal = match[2];
    if (rawKey !== undefined && rawVal !== undefined) out[unescapeXml(rawKey)] = unescapeXml(rawVal);
  }
  return out;
}

function parsePositivePort(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/u.test(trimmed)) return null;
  const num = Number.parseInt(trimmed, 10);
  return num >= 1 && num <= 65535 ? num : null;
}

const TomlServerPortSchema = z.object({
  server: z.object({ port: z.number().int().min(1).max(65535).optional() }).optional(),
});

async function readTomlServerPort(
  configFilePath: string,
  readFileIfExists: (filePath: string) => Promise<string | null>,
): Promise<{ readonly port: number | null; readonly parseError: string | null }> {
  const raw = await readFileIfExists(configFilePath);
  if (raw === null || raw.trim().length === 0) return { port: null, parseError: null };
  try {
    const validated = TomlServerPortSchema.safeParse(parseToml(raw));
    return { port: validated.success ? (validated.data.server?.port ?? null) : null, parseError: null };
  } catch (err: unknown) {
    return { port: null, parseError: err instanceof Error ? err.message : String(err) };
  }
}

function mergeRecordIntoMap(
  target: Map<string, string>,
  source: Readonly<Record<string, string>>,
): void {
  for (const [k, v] of Object.entries(source)) {
    target.set(k, v);
  }
}

/**
 * Applies systemd.exec(5) environment precedence: Environment= directives are
 * applied first, followed by EnvironmentFile= files (so keys present in an
 * EnvironmentFile override Environment=, while keys absent from the file come
 * from Environment=).
 */
async function collectLinuxUnitEnvironment(
  unitText: string,
  ctx: ServiceOpContext,
): Promise<{ readonly env: Readonly<Record<string, string>>; readonly recordedEnvFile: string | null }> {
  const directives = parseSystemdServiceDirectives(unitText);
  const inlineMap = new Map<string, string>();
  const envFiles: string[] = [];
  for (const item of directives) {
    if (item.kind === "env_inline") {
      if (item.raw.length === 0) inlineMap.clear();
      else mergeRecordIntoMap(inlineMap, parseSystemdInlineEnvironment(item.raw));
    } else if (item.path.length === 0) {
      envFiles.length = 0;
    } else {
      envFiles.push(item.path);
    }
  }
  const merged = new Map<string, string>(inlineMap);
  for (const filePath of envFiles) {
    const envText = await ctx.adapter.readFileIfExists(filePath);
    if (envText !== null) mergeRecordIntoMap(merged, parseSystemdEnvFile(envText));
  }
  const recordedEnvFile = envFiles.length > 0 ? (envFiles[envFiles.length - 1] ?? null) : null;
  return { env: Object.fromEntries(merged), recordedEnvFile };
}

export async function inspectInstalledServiceRuntime(
  ctx: ServiceOpContext,
): Promise<InstalledServiceRuntime> {
  const serviceText = await ctx.adapter.readFileIfExists(ctx.spec.paths.serviceFile);
  if (serviceText === null) {
    return {
      installed: await ctx.adapter.fileExists(ctx.spec.paths.serviceFile),
      recordedEnvFile: ctx.spec.paths.envFile,
      port: ctx.port,
      baseUrl: ctx.baseUrl,
      logDir: ctx.logDir,
    };
  }

  let recordedEnvFile: string | null = null;
  let recordedEnv: Readonly<Record<string, string>>;
  if (ctx.spec.platform === "linux") {
    const collected = await collectLinuxUnitEnvironment(serviceText, ctx);
    recordedEnv = collected.env;
    recordedEnvFile = collected.recordedEnvFile;
  } else {
    recordedEnv = parseLaunchdPlistEnvironment(serviceText);
  }

  const serviceHome = recordedEnv["HOME"]?.trim();
  const effectiveHome = serviceHome !== undefined && serviceHome.length > 0 ? serviceHome : ctx.homeDir;
  const ownPaths = resolveCliPaths(recordedEnv, effectiveHome);

  let effectivePort = ctx.port;
  if (!ctx.explicitPortOverride) {
    const envPort = parsePositivePort(recordedEnv["ORCA_PORT"]);
    if (envPort !== null) {
      effectivePort = envPort;
    } else {
      const tomlOutcome = await readTomlServerPort(ownPaths.configFilePath, (p) => ctx.adapter.readFileIfExists(p));
      const orcaHome = recordedEnv["ORCA_HOME"]?.trim();
      const defaultOwnPort =
        ownPaths.isolated && orcaHome !== undefined && orcaHome.length > 0
          ? deriveIsolatedPort(orcaHome)
          : DEFAULT_PORT;
      effectivePort = tomlOutcome.port ?? defaultOwnPort;
    }
  }

  return {
    installed: true,
    recordedEnvFile,
    port: effectivePort,
    baseUrl: `http://${LOOPBACK_HOST}:${String(effectivePort)}`,
    logDir: ownPaths.logDir,
  };
}
