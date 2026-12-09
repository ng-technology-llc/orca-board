import {
  XDG_CONFIG_HOME_ENV,
  XDG_DATA_HOME_ENV,
  XDG_STATE_HOME_ENV,
} from "../paths/data-locations.ts";
import { ORCA_ISOLATED_RUN_ENV } from "../paths/owner-copy.ts";

/**
 * Minimal non-secret environment variables safe to pass to managed subprocesses
 * (`hc connect`, `orca serve`), excluding key sockets, cloud/git/orca tokens,
 * and terminal/trace handles.
 */
export const BASE_SUBPROCESS_ENV_KEYS: readonly string[] = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "COLORTERM",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "TMPDIR",
  "TMP",
  "TEMP",
  XDG_CONFIG_HOME_ENV,
  XDG_DATA_HOME_ENV,
  XDG_STATE_HOME_ENV,
  "XDG_RUNTIME_DIR",
  "XDG_CACHE_HOME",
  "HC_SESSION",
  ORCA_ISOLATED_RUN_ENV,
  "NODE_OPTIONS",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "SYSTEMROOT",
  "COMSPEC",
  "USERPROFILE",
];

const ALLOWED_SUBPROCESS_ENV_KEYS: ReadonlySet<string> = new Set(
  BASE_SUBPROCESS_ENV_KEYS,
);

export function filterAllowedEnv(
  sourceEnv: Readonly<Record<string, string | undefined>>,
  allowedKeys: ReadonlySet<string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value !== undefined && allowedKeys.has(key)) {
      out[key] = value;
    }
  }
  return out;
}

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
