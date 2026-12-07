import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { BASE_SUBPROCESS_ENV_KEYS, filterAllowedEnv, sha256Hex } from "@orca-board/contract";

export const DEFAULT_SERVER_PORT = 47821;
const ISOLATED_PORT_BASE = 48000;
const ISOLATED_PORT_RANGE = 15000;

export interface ResolvedServerPaths {
  readonly isolated: boolean;
  readonly configDir: string;
  readonly configFile: string;
  readonly credentialsFile: string;
  readonly dataDir: string;
  readonly dbFile: string;
  readonly backupsDir: string;
  readonly stateDir: string;
  readonly logDir: string;
  readonly lockFile: string;
  readonly defaultPort: number;
}

export interface ResolvePathsOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
}

function readNonEmptyEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | null {
  const value = env[key];
  if (value === undefined) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function deriveIsolatedPort(orcaHome: string): number {
  const canonical = resolve(orcaHome);
  const hexPrefix = sha256Hex(`orca-home-port:${canonical}`).slice(0, 8);
  const hashInt = Number.parseInt(hexPrefix, 16);
  return ISOLATED_PORT_BASE + (hashInt % ISOLATED_PORT_RANGE);
}

export function resolveServerPaths(
  options?: ResolvePathsOptions,
): ResolvedServerPaths {
  const env = options?.env ?? process.env;
  const home = options?.homeDir ?? readNonEmptyEnv(env, "HOME") ?? homedir();
  const orcaHomeRaw = readNonEmptyEnv(env, "ORCA_HOME");

  const isolated = orcaHomeRaw !== null;
  const baseConfigDir = isolated
    ? join(resolve(orcaHomeRaw), "config")
    : join(
        readNonEmptyEnv(env, "XDG_CONFIG_HOME") ?? join(home, ".config"),
        "orca-board",
      );
  const baseDataDir = isolated
    ? join(resolve(orcaHomeRaw), "data")
    : join(
        readNonEmptyEnv(env, "XDG_DATA_HOME") ?? join(home, ".local", "share"),
        "orca-board",
      );
  const baseStateDir = isolated
    ? join(resolve(orcaHomeRaw), "state")
    : join(
        readNonEmptyEnv(env, "XDG_STATE_HOME") ?? join(home, ".local", "state"),
        "orca-board",
      );

  const dataDir = readNonEmptyEnv(env, "ORCA_DATA_DIR") ?? baseDataDir;
  const stateDir = readNonEmptyEnv(env, "ORCA_STATE_DIR") ?? baseStateDir;
  const logDir = readNonEmptyEnv(env, "ORCA_LOG_DIR") ?? join(stateDir, "logs");

  return {
    isolated,
    configDir: baseConfigDir,
    configFile: join(baseConfigDir, "config.toml"),
    credentialsFile: join(baseConfigDir, "owner-credential.json"),
    dataDir,
    dbFile: join(dataDir, "orca-board.sqlite"),
    backupsDir: join(dataDir, "backups"),
    stateDir,
    logDir,
    lockFile: join(stateDir, "server.lock"),
    defaultPort: isolated
      ? deriveIsolatedPort(orcaHomeRaw)
      : DEFAULT_SERVER_PORT,
  };
}

const ALLOWED_SUBPROCESS_ENV_KEYS: ReadonlySet<string> = new Set(
  BASE_SUBPROCESS_ENV_KEYS,
);

/**
 * Filters parent environment variables through a strict minimal allowlist
 * before spawning helper subprocesses (e.g. `hc connect`), preventing SSH/DBus
 * key sockets, cloud/git/orca tokens, and terminal/trace vars from leaking.
 */
export function buildScrubbedSubprocessEnv(
  sourceEnv: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  return filterAllowedEnv(sourceEnv, ALLOWED_SUBPROCESS_ENV_KEYS);
}
