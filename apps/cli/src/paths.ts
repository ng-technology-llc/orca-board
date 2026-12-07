import { isAbsolute, join, resolve } from "node:path";
import { sha256Hex } from "@orca-board/contract";

export const LOOPBACK_HOST = "127.0.0.1";
export const DEFAULT_PORT = 47821;
export const DEFAULT_API_PREFIX = "/api";
export const CONFIG_FILE_NAME = "config.toml";
export const OWNER_CREDENTIAL_FILE_NAME = "owner-credential.json";

const ISOLATED_PORT_BASE = 48000;
const ISOLATED_PORT_RANGE = 15000;

export interface CliPaths {
  readonly configDir: string;
  readonly dataDir: string;
  readonly stateDir: string;
  readonly logDir: string;
  readonly configFilePath: string;
  readonly ownerTokenPath: string;
  readonly isolated: boolean;
}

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

function readAbsoluteEnvPath(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | undefined {
  const value = readNonEmptyEnv(env, key);
  return value !== undefined && isAbsolute(value) ? value : undefined;
}

/**
 * Matches apps/server/src/adapters/paths.ts so CLI and server derive the exact
 * same isolated port for a given ORCA_HOME directory.
 */
export function deriveIsolatedPort(orcaHome: string): number {
  const canonical = resolve(orcaHome);
  const hexPrefix = sha256Hex(`orca-home-port:${canonical}`).slice(0, 8);
  const hashInt = Number.parseInt(hexPrefix, 16);
  return ISOLATED_PORT_BASE + (hashInt % ISOLATED_PORT_RANGE);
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
    const dataDir = readNonEmptyEnv(env, "ORCA_DATA_DIR") ?? join(root, "data");
    const stateDir = readNonEmptyEnv(env, "ORCA_STATE_DIR") ?? join(root, "state");
    const logDir = readNonEmptyEnv(env, "ORCA_LOG_DIR") ?? join(stateDir, "logs");
    return {
      configDir,
      dataDir,
      stateDir,
      logDir,
      configFilePath: join(configDir, CONFIG_FILE_NAME),
      ownerTokenPath: join(configDir, OWNER_CREDENTIAL_FILE_NAME),
      isolated: true,
    };
  }
  const effectiveHome = readAbsoluteEnvPath(env, "HOME") ?? homeDir;
  const xdgConfig = readAbsoluteEnvPath(env, "XDG_CONFIG_HOME");
  const xdgData = readAbsoluteEnvPath(env, "XDG_DATA_HOME");
  const xdgState = readAbsoluteEnvPath(env, "XDG_STATE_HOME");
  const configDir = join(xdgConfig ?? join(effectiveHome, ".config"), "orca-board");
  const baseDataDir = join(
    xdgData ?? join(effectiveHome, ".local", "share"),
    "orca-board",
  );
  const baseStateDir = join(
    xdgState ?? join(effectiveHome, ".local", "state"),
    "orca-board",
  );
  const dataDir = readNonEmptyEnv(env, "ORCA_DATA_DIR") ?? baseDataDir;
  const stateDir = readNonEmptyEnv(env, "ORCA_STATE_DIR") ?? baseStateDir;
  const logDir = readNonEmptyEnv(env, "ORCA_LOG_DIR") ?? join(stateDir, "logs");
  return {
    configDir,
    dataDir,
    stateDir,
    logDir,
    configFilePath: join(configDir, CONFIG_FILE_NAME),
    ownerTokenPath: join(configDir, OWNER_CREDENTIAL_FILE_NAME),
    isolated: false,
  };
}

/**
 * Enumerates all plausible owner credential locations (real OS home, env HOME,
 * XDG_CONFIG_HOME, ORCA_HOME, and --orca-home) so spoofing env vars or flags
 * inside HC_TERMINAL_ID cannot shift the owner-file protection baseline.
 */
export function collectCandidateOwnerCredentialPaths(params: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly realHomeDir: string;
  readonly resolvedOwnerPath: string;
  readonly orcaHomeOverride?: string;
}): readonly string[] {
  const candidates = new Set<string>([resolve(params.resolvedOwnerPath)]);
  candidates.add(
    resolve(params.realHomeDir, ".config", "orca-board", OWNER_CREDENTIAL_FILE_NAME),
  );
  const envHome = readAbsoluteEnvPath(params.env, "HOME");
  if (envHome !== undefined) {
    candidates.add(
      resolve(envHome, ".config", "orca-board", OWNER_CREDENTIAL_FILE_NAME),
    );
  }
  const xdgConfig = readAbsoluteEnvPath(params.env, "XDG_CONFIG_HOME");
  if (xdgConfig !== undefined) {
    candidates.add(resolve(xdgConfig, "orca-board", OWNER_CREDENTIAL_FILE_NAME));
  }
  const envOrcaHome = readNonEmptyEnv(params.env, "ORCA_HOME");
  if (envOrcaHome !== undefined) {
    candidates.add(resolve(envOrcaHome, "config", OWNER_CREDENTIAL_FILE_NAME));
  }
  const overrideHome = params.orcaHomeOverride?.trim();
  if (overrideHome !== undefined && overrideHome.length > 0) {
    candidates.add(resolve(overrideHome, "config", OWNER_CREDENTIAL_FILE_NAME));
  }
  return [...candidates];
}
