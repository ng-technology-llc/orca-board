import { join, resolve } from "node:path";
import {
  ORCA_DATA_DIR_ENV,
  ORCA_HOME_ENV,
  ORCA_LOG_DIR_ENV,
  ORCA_STATE_DIR_ENV,
  XDG_STATE_HOME_ENV,
} from "../paths/data-locations.ts";
import { ORCA_ISOLATED_RUN_ENV } from "../paths/owner-copy.ts";
import { deriveRealVerifyHcSession } from "../paths/service-identity.ts";

export const HC_SESSION_ENV = "HC_SESSION";
export const HC_SOCKET_ENV = "HC_SOCKET";
export const HC_TERMINAL_SOCKET_ENV = "HC_TERMINAL_SOCKET";
export const ORCA_HC_BIN_ENV = "ORCA_HC_BIN";
export const REAL_VERIFY_HC_STATE_SUBDIR = "hc-state";

const CLEARED_REAL_VERIFY_ENV_KEYS: ReadonlySet<string> = new Set([
  ORCA_DATA_DIR_ENV,
  ORCA_STATE_DIR_ENV,
  ORCA_LOG_DIR_ENV,
  HC_SOCKET_ENV,
  HC_TERMINAL_SOCKET_ENV,
]);

/**
 * Builds the subprocess environment for real-machine verification:
 * keeps the caller's real HOME, XDG_CONFIG_HOME (systemd looks up unit files there)
 * and XDG_RUNTIME_DIR (systemctl --user needs the user bus), pins ORCA_HOME to the
 * isolated verification directory, pins HC_SESSION to an instance-derived session and
 * XDG_STATE_HOME into the instance directory so herdr-core state is cleaned with the
 * instance, strips external ORCA_DATA_DIR / ORCA_STATE_DIR / ORCA_LOG_DIR and
 * HC_SOCKET / HC_TERMINAL_SOCKET overrides, and always sets ORCA_ISOLATED_RUN itself
 * (never reading from process.env).
 */
export function buildRealVerifyEnv(
  orcaHome: string,
  env: Readonly<Record<string, string | undefined>> = {},
): Record<string, string | undefined> {
  const trimmedHome = orcaHome.trim();
  if (trimmedHome.length === 0) {
    throw new Error(`${ORCA_HOME_ENV} must be a non-empty directory path`);
  }
  const resolvedHome = resolve(trimmedHome);
  const next: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (!CLEARED_REAL_VERIFY_ENV_KEYS.has(key)) {
      next[key] = value;
    }
  }
  next[ORCA_HOME_ENV] = resolvedHome;
  next[ORCA_ISOLATED_RUN_ENV] = "1";
  next[HC_SESSION_ENV] = deriveRealVerifyHcSession(resolvedHome);
  next[XDG_STATE_HOME_ENV] = join(resolvedHome, REAL_VERIFY_HC_STATE_SUBDIR);
  return next;
}
