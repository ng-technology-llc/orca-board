import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  defaultReadFileOutcome,
  type ReadFileOutcome,
} from "./fs-defaults.ts";
import {
  CLI_DETAIL_I18N_KEYS,
  buildCliFailure,
  type CliFailure,
  type CliTranslator,
} from "./messages.ts";
import {
  CONFIG_FILE_NAME,
  DEFAULT_API_PREFIX,
  DEFAULT_PORT,
  LOOPBACK_HOST,
  OWNER_CREDENTIAL_FILE_NAME,
  collectCandidateOwnerCredentialPaths,
  deriveIsolatedPort,
  readNonEmptyEnv,
  resolveCliPaths,
  type CliPaths,
} from "./paths.ts";
import {
  CliMergedTomlSchema,
  CliOverrideTomlSchema,
  buildConfigFailure,
  mergeConfigRecords,
  parseTomlLayer,
  validateTomlSchema,
} from "./toml-config.ts";

export {
  CONFIG_FILE_NAME,
  DEFAULT_API_PREFIX,
  DEFAULT_PORT,
  LOOPBACK_HOST,
  OWNER_CREDENTIAL_FILE_NAME,
  collectCandidateOwnerCredentialPaths,
  deriveIsolatedPort,
  readNonEmptyEnv,
  resolveCliPaths,
  type CliPaths,
};

const CLI_SRC_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULTS_TOML_PATH = join(CLI_SRC_DIR, "defaults.toml");

export interface ResolvedCliConfig {
  readonly host: typeof LOOPBACK_HOST;
  readonly port: number;
  readonly apiPrefix: string;
  readonly baseUrl: string;
  readonly apiBaseUrl: string;
  readonly paths: CliPaths;
}

export type ResolveCliConfigResult =
  | { readonly ok: true; readonly config: ResolvedCliConfig }
  | { readonly ok: false; readonly failure: CliFailure };

export interface ResolveCliConfigOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
  readonly orcaHomeOverride?: string;
  readonly urlOverride?: string;
  readonly portOverride?: string;
  readonly readFileOutcome?: (filePath: string) => Promise<ReadFileOutcome>;
  readonly translator?: CliTranslator;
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
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch (err: unknown) {
    if (err instanceof TypeError) {
      return null;
    }
    throw err;
  }
}

function unreadableConfigFailure(
  fsErrorCode: string,
  aiHint: "fix_input" | "report_internal_error",
  translator?: CliTranslator,
): CliFailure {
  return buildCliFailure({
    code: "INVALID_INPUT",
    params: { fsErrorCode },
    retryable: false,
    aiHint,
    detailKey: CLI_DETAIL_I18N_KEYS.CONFIG_UNREADABLE,
    ...(translator !== undefined ? { translator } : {}),
  });
}

type TomlOverrideResult =
  | { readonly ok: true; readonly text: string | null; readonly data: Record<string, unknown> | null; readonly filePort: number | null }
  | { readonly ok: false; readonly failure: CliFailure };

async function loadOverrideTomlLayer(
  configFilePath: string,
  readFileOutcome: (filePath: string) => Promise<ReadFileOutcome>,
  translator?: CliTranslator,
): Promise<TomlOverrideResult> {
  const overrideRead = await readFileOutcome(configFilePath);
  if (!overrideRead.ok) {
    return overrideRead.kind === "fs_error"
      ? { ok: false, failure: unreadableConfigFailure(overrideRead.code, "fix_input", translator) }
      : { ok: true, text: null, data: null, filePort: null };
  }
  const parsed = parseTomlLayer(CONFIG_FILE_NAME, overrideRead.text, translator);
  if (!parsed.ok) {
    return parsed;
  }
  const validated = validateTomlSchema(
    CONFIG_FILE_NAME,
    overrideRead.text,
    parsed.data,
    CliOverrideTomlSchema,
    translator,
  );
  if (!validated.ok) {
    return validated;
  }
  return {
    ok: true,
    text: overrideRead.text,
    data: parsed.data,
    filePort: validated.data.server?.port ?? null,
  };
}

async function loadLayeredTomlConfig(
  paths: CliPaths,
  readFileOutcome: (filePath: string) => Promise<ReadFileOutcome>,
  translator?: CliTranslator,
): Promise<
  | { readonly ok: true; readonly filePort: number | null; readonly defaultPort: number }
  | { readonly ok: false; readonly failure: CliFailure }
> {
  const defaultsRead = await defaultReadFileOutcome(DEFAULTS_TOML_PATH);
  if (!defaultsRead.ok) {
    return {
      ok: false,
      failure: unreadableConfigFailure(defaultsRead.code, "report_internal_error", translator),
    };
  }
  const defaultsParsed = parseTomlLayer("defaults.toml", defaultsRead.text, translator);
  if (!defaultsParsed.ok) {
    return defaultsParsed;
  }
  const override = await loadOverrideTomlLayer(paths.configFilePath, readFileOutcome, translator);
  if (!override.ok) {
    return override;
  }
  const merged =
    override.data !== null
      ? mergeConfigRecords(defaultsParsed.data, override.data)
      : defaultsParsed.data;
  const validatedMerged = validateTomlSchema(
    override.text !== null ? CONFIG_FILE_NAME : "defaults.toml",
    override.text ?? defaultsRead.text,
    merged,
    CliMergedTomlSchema,
    translator,
  );
  if (!validatedMerged.ok) {
    return validatedMerged;
  }
  return {
    ok: true,
    filePort: override.filePort,
    defaultPort: validatedMerged.data.server.port,
  };
}

function buildUrlConfig(
  explicitUrl: string,
  apiPrefix: string,
  paths: CliPaths,
  translator?: CliTranslator,
): ResolveCliConfigResult {
  const parsedUrl = parseUrlString(explicitUrl);
  if (parsedUrl === null) {
    return {
      ok: false,
      failure: buildConfigFailure({
        source: "ORCA_URL",
        line: null,
        field: "url",
        reason: "Expected an http:// or https:// URL",
        hint: "Set ORCA_URL or --url to e.g. http://127.0.0.1:47821.",
        ...(translator !== undefined ? { translator } : {}),
      }),
    };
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
      host: LOOPBACK_HOST,
      port,
      apiPrefix,
      baseUrl,
      apiBaseUrl: `${baseUrl}${apiPrefix}`,
      paths,
    },
  };
}

function resolveConfiguredPort(
  options: ResolveCliConfigOptions,
  paths: CliPaths,
  layered: { readonly filePort: number | null; readonly defaultPort: number },
):
  | { readonly ok: true; readonly port: number }
  | { readonly ok: false; readonly failure: CliFailure } {
  const rawPort = options.portOverride ?? readNonEmptyEnv(options.env, "ORCA_PORT");
  if (rawPort !== undefined) {
    const parsed = parsePortString(rawPort);
    if (parsed === null) {
      return {
        ok: false,
        failure: buildConfigFailure({
          source: options.portOverride !== undefined ? "--port" : "ORCA_PORT",
          line: null,
          field: "server.port",
          reason: `Expected an integer between 1 and 65535, got "${rawPort}"`,
          hint: "Pass an integer port between 1 and 65535.",
          ...(options.translator !== undefined ? { translator: options.translator } : {}),
        }),
      };
    }
    return { ok: true, port: parsed };
  }
  if (layered.filePort !== null) {
    return { ok: true, port: layered.filePort };
  }
  if (paths.isolated) {
    const root = options.orcaHomeOverride ?? readNonEmptyEnv(options.env, "ORCA_HOME") ?? "";
    return { ok: true, port: deriveIsolatedPort(root) };
  }
  return { ok: true, port: layered.defaultPort };
}

export async function resolveCliConfig(
  options: ResolveCliConfigOptions,
): Promise<ResolveCliConfigResult> {
  const paths = resolveCliPaths(options.env, options.homeDir, options.orcaHomeOverride);
  const readFileOutcome = options.readFileOutcome ?? defaultReadFileOutcome;
  const layered = await loadLayeredTomlConfig(paths, readFileOutcome, options.translator);
  if (!layered.ok) {
    return layered;
  }

  const rawPrefix = readNonEmptyEnv(options.env, "ORCA_API_PREFIX") ?? DEFAULT_API_PREFIX;
  if (!rawPrefix.startsWith("/")) {
    return {
      ok: false,
      failure: buildConfigFailure({
        source: "ORCA_API_PREFIX",
        line: null,
        field: "apiPrefix",
        reason: "API prefix must start with '/'",
        hint: "Set ORCA_API_PREFIX=/api or leave unset.",
        ...(options.translator !== undefined ? { translator: options.translator } : {}),
      }),
    };
  }
  const apiPrefix = normalizeApiPrefix(rawPrefix);

  const explicitUrl = options.urlOverride ?? readNonEmptyEnv(options.env, "ORCA_URL");
  if (explicitUrl !== undefined) {
    return buildUrlConfig(explicitUrl, apiPrefix, paths, options.translator);
  }

  const portResult = resolveConfiguredPort(options, paths, layered);
  if (!portResult.ok) {
    return portResult;
  }
  const baseUrl = `http://${LOOPBACK_HOST}:${String(portResult.port)}`;
  return {
    ok: true,
    config: {
      host: LOOPBACK_HOST,
      port: portResult.port,
      apiPrefix,
      baseUrl,
      apiBaseUrl: `${baseUrl}${apiPrefix}`,
      paths,
    },
  };
}
