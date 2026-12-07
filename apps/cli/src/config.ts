import { join, resolve } from "node:path";
import { parseJson, sha256Hex } from "@orca-board/contract";
import { z } from "zod";
import {
  CLI_DETAIL_I18N_KEYS,
  buildCliFailure,
  type CliFailure,
  type CliTranslator,
} from "./messages.ts";

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 47130;
export const DEFAULT_API_PREFIX = "/api";

const ISOLATED_PORT_BASE = 48000;
const ISOLATED_PORT_SPAN = 10000;

export const CliConfigFileSchema = z.strictObject({
  host: z.string().min(1).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  apiPrefix: z.string().startsWith("/").optional(),
});
export type CliConfigFile = z.infer<typeof CliConfigFileSchema>;

export interface CliPaths {
  readonly configDir: string;
  readonly dataDir: string;
  readonly configFilePath: string;
  readonly ownerTokenPath: string;
  readonly isolated: boolean;
}

export interface ResolvedCliConfig {
  readonly host: string;
  readonly port: number;
  readonly apiPrefix: string;
  readonly baseUrl: string;
  readonly apiBaseUrl: string;
  readonly paths: CliPaths;
}

export type ResolveCliConfigResult =
  | { readonly ok: true; readonly config: ResolvedCliConfig }
  | { readonly ok: false; readonly failure: CliFailure };

export function readNonEmptyEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | undefined {
  const raw = env[key];
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function deriveIsolatedPort(orcaHome: string): number {
  const digest = sha256Hex(resolve(orcaHome));
  const value = Number.parseInt(digest.slice(0, 8), 16);
  return ISOLATED_PORT_BASE + (value % ISOLATED_PORT_SPAN);
}

export function resolveCliPaths(
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
  orcaHomeOverride?: string,
): CliPaths {
  const orcaHome =
    orcaHomeOverride !== undefined && orcaHomeOverride.trim().length > 0
      ? orcaHomeOverride.trim()
      : readNonEmptyEnv(env, "ORCA_HOME");
  if (orcaHome !== undefined) {
    const root = resolve(orcaHome);
    const configDir = join(root, "config");
    const dataDir = join(root, "data");
    return {
      configDir,
      dataDir,
      configFilePath: join(configDir, "config.json"),
      ownerTokenPath: join(dataDir, "owner-token"),
      isolated: true,
    };
  }
  const xdgConfig = readNonEmptyEnv(env, "XDG_CONFIG_HOME");
  const xdgData = readNonEmptyEnv(env, "XDG_DATA_HOME");
  const configDir = join(xdgConfig ?? join(homeDir, ".config"), "orca-board");
  const dataDir = join(xdgData ?? join(homeDir, ".local", "share"), "orca-board");
  return {
    configDir,
    dataDir,
    configFilePath: join(configDir, "config.json"),
    ownerTokenPath: join(dataDir, "owner-token"),
    isolated: false,
  };
}

function normalizeApiPrefix(prefix: string): string {
  if (prefix === "/") {
    return "";
  }
  return prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
}

function parsePortString(raw: string): number | null {
  if (!/^[1-9][0-9]{0,4}$/u.test(raw)) {
    return null;
  }
  const parsed = Number.parseInt(raw, 10);
  return parsed >= 1 && parsed <= 65535 ? parsed : null;
}

function parseUrlString(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return url;
  } catch (err: unknown) {
    if (err instanceof TypeError) {
      return null;
    }
    throw err;
  }
}

async function readOptionalConfigFile(
  configFilePath: string,
  readFileText: (filePath: string) => Promise<string | null>,
  translator?: CliTranslator,
): Promise<
  | { readonly ok: true; readonly data: CliConfigFile }
  | { readonly ok: false; readonly failure: CliFailure }
> {
  const raw = await readFileText(configFilePath);
  if (raw === null) {
    return { ok: true, data: {} };
  }
  try {
    const data = parseJson(raw, CliConfigFileSchema);
    return { ok: true, data };
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      failure: buildCliFailure({
        code: "INVALID_INPUT",
        params: { field: "config", reason },
        retryable: false,
        aiHint: "fix_input",
        detailKey: CLI_DETAIL_I18N_KEYS.INVALID_CONFIG,
        ...(translator !== undefined ? { translator } : {}),
      }),
    };
  }
}

export interface ResolveCliConfigOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
  readonly orcaHomeOverride?: string;
  readonly urlOverride?: string;
  readonly hostOverride?: string;
  readonly portOverride?: string;
  readonly readFileText: (filePath: string) => Promise<string | null>;
  readonly translator?: CliTranslator;
}

function invalidConfigField(
  field: string,
  translator?: CliTranslator,
): ResolveCliConfigResult {
  return {
    ok: false,
    failure: buildCliFailure({
      code: "INVALID_INPUT",
      params: { field },
      retryable: false,
      aiHint: "fix_input",
      detailKey: CLI_DETAIL_I18N_KEYS.INVALID_CONFIG,
      ...(translator !== undefined ? { translator } : {}),
    }),
  };
}

function buildConfigFromUrl(
  explicitUrl: string,
  apiPrefix: string,
  paths: CliPaths,
  translator?: CliTranslator,
): ResolveCliConfigResult {
  const parsedUrl = parseUrlString(explicitUrl);
  if (parsedUrl === null) {
    return invalidConfigField("url", translator);
  }
  const baseUrl = parsedUrl.origin;
  const port =
    parsedUrl.port.length > 0
      ? Number.parseInt(parsedUrl.port, 10)
      : parsedUrl.protocol === "https:"
        ? 443
        : 80;
  return {
    ok: true,
    config: {
      host: parsedUrl.hostname,
      port,
      apiPrefix,
      baseUrl,
      apiBaseUrl: `${baseUrl}${apiPrefix}`,
      paths,
    },
  };
}

function resolvePort(
  options: ResolveCliConfigOptions,
  fileData: CliConfigFile,
  paths: CliPaths,
):
  | { readonly ok: true; readonly port: number }
  | { readonly ok: false; readonly failure: CliFailure } {
  const rawPort = options.portOverride ?? readNonEmptyEnv(options.env, "ORCA_PORT");
  if (rawPort !== undefined) {
    const parsed = parsePortString(rawPort);
    return parsed !== null
      ? { ok: true, port: parsed }
      : {
          ok: false,
          failure: buildCliFailure({
            code: "INVALID_INPUT",
            params: { field: "port" },
            retryable: false,
            aiHint: "fix_input",
            detailKey: CLI_DETAIL_I18N_KEYS.INVALID_CONFIG,
            ...(options.translator !== undefined
              ? { translator: options.translator }
              : {}),
          }),
        };
  }
  if (fileData.port !== undefined) {
    return { ok: true, port: fileData.port };
  }
  if (paths.isolated) {
    const isolatedRoot =
      options.orcaHomeOverride ?? readNonEmptyEnv(options.env, "ORCA_HOME") ?? "";
    return { ok: true, port: deriveIsolatedPort(isolatedRoot) };
  }
  return { ok: true, port: DEFAULT_PORT };
}

export async function resolveCliConfig(
  options: ResolveCliConfigOptions,
): Promise<ResolveCliConfigResult> {
  const paths = resolveCliPaths(
    options.env,
    options.homeDir,
    options.orcaHomeOverride,
  );
  const fileResult = await readOptionalConfigFile(
    paths.configFilePath,
    options.readFileText,
    options.translator,
  );
  if (!fileResult.ok) {
    return fileResult;
  }

  const rawPrefix =
    readNonEmptyEnv(options.env, "ORCA_API_PREFIX") ??
    fileResult.data.apiPrefix ??
    DEFAULT_API_PREFIX;
  if (!rawPrefix.startsWith("/")) {
    return invalidConfigField("apiPrefix", options.translator);
  }
  const apiPrefix = normalizeApiPrefix(rawPrefix);

  const explicitUrl = options.urlOverride ?? readNonEmptyEnv(options.env, "ORCA_URL");
  if (explicitUrl !== undefined) {
    return buildConfigFromUrl(explicitUrl, apiPrefix, paths, options.translator);
  }

  const host =
    options.hostOverride ??
    readNonEmptyEnv(options.env, "ORCA_HOST") ??
    fileResult.data.host ??
    DEFAULT_HOST;

  const portResult = resolvePort(options, fileResult.data, paths);
  if (!portResult.ok) {
    return portResult;
  }
  const baseUrl = `http://${host}:${String(portResult.port)}`;
  return {
    ok: true,
    config: {
      host,
      port: portResult.port,
      apiPrefix,
      baseUrl,
      apiBaseUrl: `${baseUrl}${apiPrefix}`,
      paths,
    },
  };
}
