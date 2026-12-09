import { resolve } from "node:path";
import {
  ORCA_DATA_DIR_ENV,
  ORCA_HOME_ENV,
  ORCA_LOG_DIR_ENV,
  ORCA_STATE_DIR_ENV,
} from "../paths/data-locations.ts";
import { ORCA_ISOLATED_RUN_ENV } from "../paths/owner-copy.ts";

const CLEARED_DIR_OVERRIDE_KEYS: ReadonlySet<string> = new Set([
  ORCA_DATA_DIR_ENV,
  ORCA_STATE_DIR_ENV,
  ORCA_LOG_DIR_ENV,
]);

/**
 * Builds the subprocess environment for real-machine verification:
 * keeps the caller's real HOME and XDG_CONFIG_HOME (systemd looks up unit files there),
 * pins ORCA_HOME to the isolated verification directory, strips external
 * ORCA_DATA_DIR / ORCA_STATE_DIR / ORCA_LOG_DIR overrides, and always sets
 * ORCA_ISOLATED_RUN itself (never reading from process.env).
 */
export function buildRealVerifyEnv(
  orcaHome: string,
  env: Readonly<Record<string, string | undefined>> = {},
): Record<string, string | undefined> {
  const trimmedHome = orcaHome.trim();
  if (trimmedHome.length === 0) {
    throw new Error(`${ORCA_HOME_ENV} must be a non-empty directory path`);
  }
  const next: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (!CLEARED_DIR_OVERRIDE_KEYS.has(key)) {
      next[key] = value;
    }
  }
  next[ORCA_HOME_ENV] = resolve(trimmedHome);
  next[ORCA_ISOLATED_RUN_ENV] = "1";
  return next;
}
