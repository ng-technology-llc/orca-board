import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseToml, TomlError } from "smol-toml";
import type { z } from "zod";
import {
  PartialOverrideConfigSchema,
  RawConfigSchema,
  findTomlPathLine,
  mergeRawConfigObjects,
  type RawConfig,
} from "./config-schema.ts";
import {
  resolveServerPaths,
  type ResolvedServerPaths,
} from "./paths.ts";

export interface ConfigIssueDetail {
  readonly source: string;
  readonly line: number | null;
  readonly column: number | null;
  readonly path: string;
  readonly message: string;
  readonly hint: string;
}

export class ConfigValidationError extends Error {
  readonly issues: readonly ConfigIssueDetail[];

  constructor(issues: readonly ConfigIssueDetail[]) {
    const summary = issues
      .map((issue) => {
        const loc =
          issue.line !== null
            ? `${issue.source}:${String(issue.line)}${issue.column !== null ? `:${String(issue.column)}` : ""}`
            : issue.source;
        const field = issue.path.length > 0 ? ` (${issue.path})` : "";
        return `${loc}${field}: ${issue.message}. Hint: ${issue.hint}`;
      })
      .join("\n");
    super(`Invalid configuration:\n${summary}`);
    this.name = "ConfigValidationError";
    this.issues = issues;
  }
}

export interface ServerConfig {
  readonly paths: ResolvedServerPaths;
  readonly server: RawConfig["server"];
  readonly herdr: RawConfig["herdr"];
  readonly logging: RawConfig["logging"];
  readonly hub: RawConfig["hub"];
  readonly frontGate: RawConfig["front_gate"] & {
    readonly privateGitleaksConfigPath: string;
    readonly memosToken: string | null;
  };
  readonly isolation: NonNullable<RawConfig["isolation"]>;
  readonly models: NonNullable<RawConfig["models"]>;
  readonly providers: NonNullable<RawConfig["providers"]>;
  readonly isolation: NonNullable<RawConfig["isolation"]>;
  readonly agents: {
    readonly known_commands: NonNullable<
      NonNullable<RawConfig["agents"]>["known_commands"]
    >;
  };
  readonly ownerTokenOverride: string | null;
}

export interface LoadConfigOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly readFileText?: (filePath: string) => string | null;
}

const ADAPTERS_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULTS_TOML_PATH = join(ADAPTERS_DIR, "defaults.toml");

function defaultReadFileOrNull(filePath: string): string | null {
  try {
    return readFileSync(filePath, "utf8");
  } catch (err: unknown) {
    if (
      err instanceof Error &&
      "code" in err &&
      err.code === "ENOENT"
    ) {
      return null;
    }
    throw err;
  }
}

function parseTomlDocument(
  sourceLabel: string,
  tomlText: string,
): Record<string, unknown> {
  try {
    return parseToml(tomlText);
  } catch (err: unknown) {
    if (err instanceof TomlError) {
      throw new ConfigValidationError([
        {
          source: sourceLabel,
          line: err.line,
          column: err.column,
          path: "",
          message: err.message,
          hint: "Fix the TOML syntax error on the indicated line (check quotes, brackets, and key = value format).",
        },
      ]);
    }
    throw err;
  }
}

function hintForZodIssue(issue: z.core.$ZodIssue): string {
  const pathText = issue.path.map((segment) => String(segment)).join(".");
  if (pathText === "server.host") {
    return 'Set server.host = "127.0.0.1" (binding to non-loopback interfaces is prohibited).';
  }
  if (pathText === "server.port") {
    return "Set server.port to an integer between 0 and 65535 (or use ORCA_PORT).";
  }
  if (issue.code === "unrecognized_keys") {
    return `Remove unknown keys (${issue.keys.join(", ")}) or check spelling against defaults.toml.`;
  }
  return "Check the expected type and allowed range in defaults.toml.";
}

function formatZodIssues(
  sourceLabel: string,
  tomlText: string,
  issues: readonly z.core.$ZodIssue[],
): ConfigIssueDetail[] {
  return issues.map((issue) => {
    const lookupPath =
      issue.code === "unrecognized_keys" && issue.keys[0] !== undefined
        ? [...issue.path, issue.keys[0]]
        : issue.path;
    return {
      source: sourceLabel,
      line: findTomlPathLine(tomlText, lookupPath),
      column: null,
      path: issue.path.map((segment) => String(segment)).join("."),
      message: issue.message,
      hint: hintForZodIssue(issue),
    };
  });
}

function parsePortEnv(
  env: Readonly<Record<string, string | undefined>>,
): number | null {
  const raw = env["ORCA_PORT"];
  if (raw === undefined || raw.trim().length === 0) {
    return null;
  }
  if (!/^\d+$/u.test(raw.trim())) {
    throw new ConfigValidationError([
      {
        source: "env:ORCA_PORT",
        line: null,
        column: null,
        path: "server.port",
        message: `Expected an integer port, got "${raw.trim()}"`,
        hint: "Set ORCA_PORT to an integer between 0 and 65535.",
      },
    ]);
  }
  const parsed = Number.parseInt(raw.trim(), 10);
  if (parsed < 0 || parsed > 65535) {
    throw new ConfigValidationError([
      {
        source: "env:ORCA_PORT",
        line: null,
        column: null,
        path: "server.port",
        message: `Port ${String(parsed)} is out of range (0..65535)`,
        hint: "Set ORCA_PORT to an integer between 0 and 65535.",
      },
    ]);
  }
  return parsed;
}

function extractFrontGateEnvOverrides(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, unknown> {
  const override: Record<string, unknown> = {};
  const envPrivateGitleaks = env["ORCA_BOARD_PRIVATE_GITLEAKS"]?.trim();
  if (envPrivateGitleaks !== undefined && envPrivateGitleaks.length > 0) {
    override["private_gitleaks_config"] = envPrivateGitleaks;
  }
  const envMemosUrl = env["MEMOS_URL"]?.trim();
  if (envMemosUrl !== undefined && envMemosUrl.length > 0) {
    override["memos_url"] = envMemosUrl;
  }
  return override;
}

function readOptionalEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | null {
  const trimmed = env[key]?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : null;
}

function applyEnvironmentOverrides(
  merged: Record<string, unknown>,
  overrideObject: Record<string, unknown>,
  paths: ResolvedServerPaths,
  env: Readonly<Record<string, string | undefined>>,
): {
  readonly nextConfig: Record<string, unknown>;
  readonly ownerTokenOverride: string | null;
  readonly memosToken: string | null;
} {
  const serverOverride: Record<string, unknown> = {};
  const overrideServerSection = overrideObject["server"];
  const hasExplicitFilePort =
    typeof overrideServerSection === "object" &&
    overrideServerSection !== null &&
    "port" in overrideServerSection;

  const envPort = parsePortEnv(env);
  if (envPort !== null) {
    serverOverride["port"] = envPort;
  } else if (paths.isolated && !hasExplicitFilePort) {
    serverOverride["port"] = paths.defaultPort;
  }

  const envHcBin = readOptionalEnv(env, "ORCA_HC_BIN");
  const frontGateOverride = extractFrontGateEnvOverrides(env);
  const envLayer: Record<string, unknown> = {};
  if (Object.keys(serverOverride).length > 0) envLayer["server"] = serverOverride;
  if (envHcBin !== null) envLayer["herdr"] = { bin: envHcBin };
  if (Object.keys(frontGateOverride).length > 0) envLayer["front_gate"] = frontGateOverride;

  return {
    nextConfig: mergeRawConfigObjects(merged, envLayer),
    ownerTokenOverride: readOptionalEnv(env, "ORCA_OWNER_TOKEN"),
    memosToken: readOptionalEnv(env, "MEMOS_TOKEN"),
  };
}

export function loadServerConfig(options?: LoadConfigOptions): ServerConfig {
  const env = options?.env ?? process.env;
  const readText = options?.readFileText ?? defaultReadFileOrNull;
  const paths = resolveServerPaths({
    env,
    ...(options?.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
  });

  const defaultsText = readFileSync(DEFAULTS_TOML_PATH, "utf8");
  const defaultsObj = parseTomlDocument("defaults.toml", defaultsText);
  const overrideText = readText(paths.configFile);
  let overrideObj: Record<string, unknown> = {};

  if (overrideText !== null && overrideText.trim().length > 0) {
    overrideObj = parseTomlDocument(paths.configFile, overrideText);
    const partialResult = PartialOverrideConfigSchema.safeParse(overrideObj);
    if (!partialResult.success) {
      throw new ConfigValidationError(
        formatZodIssues(paths.configFile, overrideText, partialResult.error.issues),
      );
    }
  }

  const mergedWithFile = mergeRawConfigObjects(defaultsObj, overrideObj);
  const { nextConfig, ownerTokenOverride, memosToken } = applyEnvironmentOverrides(
    mergedWithFile,
    overrideObj,
    paths,
    env,
  );
  const validated = RawConfigSchema.safeParse(nextConfig);
  if (!validated.success) {
    const sourceLabel = overrideText !== null ? paths.configFile : "defaults.toml";
    const sourceText = overrideText ?? defaultsText;
    throw new ConfigValidationError(
      formatZodIssues(sourceLabel, sourceText, validated.error.issues),
    );
  }

  return {
    paths,
    server: validated.data.server,
    herdr: validated.data.herdr,
    logging: validated.data.logging,
    hub: validated.data.hub,
    frontGate: {
      ...validated.data.front_gate,
      privateGitleaksConfigPath:
        validated.data.front_gate.private_gitleaks_config ??
        join(paths.configDir, "gitleaks-private.toml"),
      memosToken,
    },
    isolation: validated.data.isolation ?? {},
    models: validated.data.models ?? [],
    providers: validated.data.providers ?? {},
    isolation: validated.data.isolation ?? {},
    agents: {
      known_commands: validated.data.agents?.known_commands ?? [],
    },
    ownerTokenOverride,
  };
}
