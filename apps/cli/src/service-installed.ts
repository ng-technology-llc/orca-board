import { join, resolve } from "node:path";
import { parse as parseToml } from "smol-toml";
import { z } from "zod";
import { LOOPBACK_HOST, deriveIsolatedPort } from "./paths.ts";
import type { ServiceOpContext } from "./service-types.ts";

export interface InstalledServiceRuntime {
  readonly installed: boolean;
  readonly recordedEnvFile: string | null;
  readonly port: number;
  readonly baseUrl: string;
  readonly logDir: string;
}

export function parseSystemdUnitEnvironmentFile(unitText: string): string | null {
  for (const rawLine of unitText.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#") || trimmed.startsWith(";")) {
      continue;
    }
    if (!trimmed.startsWith("EnvironmentFile=")) {
      continue;
    }
    let rawPath = trimmed.slice("EnvironmentFile=".length).trim();
    if (rawPath.startsWith("-")) {
      rawPath = rawPath.slice(1).trim();
    }
    if (rawPath.length > 0) {
      return rawPath.replaceAll("%%", "%");
    }
  }
  return null;
}

function unescapeSystemdEnvValue(raw: string): string {
  const unquoted =
    raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')
      ? raw.slice(1, -1)
      : raw;
  return unquoted
    .replaceAll("\\n", "\n")
    .replaceAll("\\r", "\r")
    .replaceAll('\\"', '"')
    .replaceAll("\\\\", "\\");
}

export function parseSystemdEnvFile(
  envText: string,
): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const rawLine of envText.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIdx).trim();
    const rawVal = trimmed.slice(eqIdx + 1).trim();
    if (key.length > 0) {
      out[key] = unescapeSystemdEnvValue(rawVal);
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

export function parseLaunchdPlistEnvironment(
  plistText: string,
): Readonly<Record<string, string>> {
  const sectionMatch =
    /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/u.exec(plistText);
  const body = sectionMatch?.[1];
  if (body === undefined) {
    return {};
  }
  const out: Record<string, string> = {};
  const pairRe = /<key>([\s\S]*?)<\/key>\s*<string>([\s\S]*?)<\/string>/gu;
  for (const match of body.matchAll(pairRe)) {
    const rawKey = match[1];
    const rawVal = match[2];
    if (rawKey !== undefined && rawVal !== undefined) {
      out[unescapeXml(rawKey)] = unescapeXml(rawVal);
    }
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
  server: z
    .object({
      port: z.number().int().min(1).max(65535).optional(),
    })
    .optional(),
});

async function readTomlServerPort(
  configFilePath: string,
  readFileIfExists: (filePath: string) => Promise<string | null>,
): Promise<{ readonly port: number | null; readonly parseError: string | null }> {
  const raw = await readFileIfExists(configFilePath);
  if (raw === null || raw.trim().length === 0) {
    return { port: null, parseError: null };
  }
  try {
    const validated = TomlServerPortSchema.safeParse(parseToml(raw));
    return {
      port: validated.success ? (validated.data.server?.port ?? null) : null,
      parseError: null,
    };
  } catch (err: unknown) {
    return {
      port: null,
      parseError: err instanceof Error ? err.message : String(err),
    };
  }
}

function resolveRecordedLogDir(
  recordedEnv: Readonly<Record<string, string>>,
  fallbackLogDir: string,
): string {
  const explicitLog = recordedEnv["ORCA_LOG_DIR"]?.trim();
  if (explicitLog !== undefined && explicitLog.length > 0) return explicitLog;
  const explicitState = recordedEnv["ORCA_STATE_DIR"]?.trim();
  if (explicitState !== undefined && explicitState.length > 0) return join(explicitState, "logs");
  const orcaHome = recordedEnv["ORCA_HOME"]?.trim();
  if (orcaHome !== undefined && orcaHome.length > 0) return join(resolve(orcaHome), "state", "logs");
  return fallbackLogDir;
}

export async function inspectInstalledServiceRuntime(
  ctx: ServiceOpContext,
): Promise<InstalledServiceRuntime> {
  const serviceText = await ctx.adapter.readFileIfExists(ctx.spec.paths.serviceFile);
  if (serviceText === null) {
    const exists = await ctx.adapter.fileExists(ctx.spec.paths.serviceFile);
    return {
      installed: exists,
      recordedEnvFile: ctx.spec.paths.envFile,
      port: ctx.port,
      baseUrl: ctx.baseUrl,
      logDir: ctx.logDir,
    };
  }

  let recordedEnvFile = ctx.spec.paths.envFile;
  let recordedEnv: Readonly<Record<string, string>> = {};
  if (ctx.spec.platform === "linux") {
    const parsedEnvPath = parseSystemdUnitEnvironmentFile(serviceText);
    if (parsedEnvPath !== null) recordedEnvFile = parsedEnvPath;
    if (recordedEnvFile !== null) {
      const envText = await ctx.adapter.readFileIfExists(recordedEnvFile);
      if (envText !== null) recordedEnv = parseSystemdEnvFile(envText);
    }
  } else {
    recordedEnv = parseLaunchdPlistEnvironment(serviceText);
  }

  let effectivePort = ctx.port;
  if (!ctx.explicitPortOverride) {
    const envPort = parsePositivePort(recordedEnv["ORCA_PORT"]);
    const orcaHome = recordedEnv["ORCA_HOME"]?.trim();
    if (envPort !== null) {
      effectivePort = envPort;
    } else if (orcaHome !== undefined && orcaHome.length > 0) {
      const tomlOutcome = await readTomlServerPort(
        join(resolve(orcaHome), "config", "config.toml"),
        (p) => ctx.adapter.readFileIfExists(p),
      );
      effectivePort = tomlOutcome.port ?? deriveIsolatedPort(orcaHome);
    }
  }

  return {
    installed: true,
    recordedEnvFile,
    port: effectivePort,
    baseUrl: `http://${LOOPBACK_HOST}:${String(effectivePort)}`,
    logDir: resolveRecordedLogDir(recordedEnv, ctx.logDir),
  };
}

export interface ParsedSystemdShow {
  readonly loadState: string;
  readonly activeState: string;
  readonly subState: string;
  readonly unitFileState: string;
  readonly mainPid: number | null;
  readonly execMainStatus: number | null;
}

export function parseSystemctlShowOutput(stdout: string): ParsedSystemdShow {
  const map = new Map<string, string>();
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const eqIdx = rawLine.indexOf("=");
    if (eqIdx <= 0) continue;
    map.set(rawLine.slice(0, eqIdx).trim(), rawLine.slice(eqIdx + 1).trim());
  }
  const parsedPid = Number.parseInt(map.get("MainPID") ?? "", 10);
  const parsedExit = Number.parseInt(map.get("ExecMainStatus") ?? "", 10);
  return {
    loadState: map.get("LoadState") ?? "unknown",
    activeState: map.get("ActiveState") ?? "unknown",
    subState: map.get("SubState") ?? "unknown",
    unitFileState: map.get("UnitFileState") ?? "unknown",
    mainPid: Number.isInteger(parsedPid) && parsedPid > 0 ? parsedPid : null,
    execMainStatus: Number.isInteger(parsedExit) ? parsedExit : null,
  };
}

export function parseLingerOutput(stdout: string): boolean | null {
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed === "Linger=yes") return true;
    if (trimmed === "Linger=no") return false;
  }
  return null;
}

export interface ParsedLaunchctlPrint {
  readonly state: string;
  readonly pid: number | null;
  readonly lastExitCode: number | null;
}

export function parseLaunchctlPrintOutput(stdout: string): ParsedLaunchctlPrint {
  let state = "unknown";
  let pid: number | null = null;
  let lastExitCode: number | null = null;
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (state === "unknown" && trimmed.startsWith("state = ")) {
      state = trimmed.slice("state = ".length).trim();
    } else if (pid === null && trimmed.startsWith("pid = ")) {
      const parsed = Number.parseInt(trimmed.slice("pid = ".length).trim(), 10);
      if (Number.isInteger(parsed) && parsed > 0) pid = parsed;
    } else if (lastExitCode === null && trimmed.startsWith("last exit code = ")) {
      const val = trimmed.slice("last exit code = ".length).trim();
      if (/^-?\d+$/u.test(val)) lastExitCode = Number.parseInt(val, 10);
    }
  }
  return { state, pid, lastExitCode };
}
