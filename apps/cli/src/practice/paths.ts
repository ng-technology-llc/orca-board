import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { sha256Hex } from "@orca-board/contract";
import { deriveIsolatedPort, readNonEmptyEnv } from "../paths.ts";
import type { PracticeIsolationEnv } from "./types.ts";

const DEFAULT_PRACTICE_DIR_NAME = "orca-board-practice";
export const PRACTICE_SESSION_PREFIX = "orca-p-";
const MAX_UNIX_SOCKET_BYTES = 96;
const PRACTICE_MANIFEST_FILE_NAME = "manifest.json";
const PRACTICE_ENV_FILE_NAME = "env.sh";

const SCRUBBED_HC_ENV_KEYS: ReadonlySet<string> = new Set([
  "HC_TERMINAL_ID",
  "HC_SOCKET",
  "TRACEPARENT",
  "TRACESTATE",
  "ORCA_OWNER_TOKEN",
  "ORCA_TOKEN",
  "ORCA_TOKEN_FILE",
  "ORCA_URL",
  "ORCA_PORT",
  "ORCA_API_PREFIX",
  "ORCA_DATA_DIR",
  "ORCA_STATE_DIR",
  "ORCA_LOG_DIR",
  "ORCA_HOME",
]);

export interface OriginalXdgPaths {
  readonly configHome: string;
  readonly dataHome: string;
  readonly stateHome: string;
}

export function resolveDefaultPracticeRoot(
  env: Readonly<Record<string, string | undefined>> = process.env,
  tempBaseDir: string = tmpdir(),
): string {
  const fromEnv = readNonEmptyEnv(env, "ORCA_PRACTICE_DIR");
  if (fromEnv !== undefined) {
    return resolve(fromEnv);
  }
  return resolve(tempBaseDir, DEFAULT_PRACTICE_DIR_NAME);
}

function derivePracticeSessionName(rootDir: string): string {
  const canonical = resolve(rootDir);
  const digest = sha256Hex(`orca-practice-session:${canonical}`).slice(0, 8);
  return `${PRACTICE_SESSION_PREFIX}${digest}`;
}

function fitsUnixSocketLimit(runtimeDir: string, hcSession: string): boolean {
  const sockPath = join(runtimeDir, "herdr-core", `${hcSession}.sock`);
  return Buffer.byteLength(sockPath, "utf8") <= MAX_UNIX_SOCKET_BYTES;
}

function resolveIsolatedRuntimeDir(
  canonicalRoot: string,
  hcSession: string,
  tempBaseDir: string = tmpdir(),
): string {
  const inRoot = join(canonicalRoot, "rt");
  if (fitsUnixSocketLimit(inRoot, hcSession)) {
    return inRoot;
  }
  const inTmp = join(resolve(tempBaseDir), hcSession);
  if (fitsUnixSocketLimit(inTmp, hcSession)) {
    return inTmp;
  }
  return join("/tmp", hcSession);
}

export function buildPracticeIsolationEnv(rootDir: string): PracticeIsolationEnv {
  const canonicalRoot = resolve(rootDir);
  const orcaHome = join(canonicalRoot, "orca-home");
  const hcXdgBase = join(canonicalRoot, "hc-xdg");
  const hcSession = derivePracticeSessionName(canonicalRoot);
  return {
    rootDir: canonicalRoot,
    orcaHome,
    orcaPort: deriveIsolatedPort(orcaHome),
    hcSession,
    hcXdgConfigHome: join(hcXdgBase, "config"),
    hcXdgDataHome: join(hcXdgBase, "data"),
    hcXdgStateHome: join(hcXdgBase, "state"),
    hcXdgRuntimeDir: resolveIsolatedRuntimeDir(canonicalRoot, hcSession),
  };
}

function isPathInsideDir(childPath: string, parentDir: string): boolean {
  const rel = relative(resolve(parentDir), resolve(childPath));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function findEnclosingGitDir(
  targetPath: string,
  pathExists: (candidate: string) => boolean = existsSync,
): string | null {
  let current = resolve(targetPath);
  for (let depth = 0; depth < 64; depth += 1) {
    if (pathExists(join(current, ".git"))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
  return null;
}

export function assertPracticeRootOutsideRepo(
  rootDir: string,
  pathExists: (candidate: string) => boolean = existsSync,
): void {
  const canonical = resolve(rootDir);
  if (canonical === dirname(canonical)) {
    throw new Error(
      `Refusing to use filesystem root "${canonical}" as practice workspace directory.`,
    );
  }
  const enclosingRepo = findEnclosingGitDir(canonical, pathExists);
  if (enclosingRepo !== null) {
    throw new Error(
      `Practice directory "${canonical}" is inside git repository "${enclosingRepo}". Generated practice files must never live inside a repository; choose a directory outside any git repo (default: system temp dir).`,
    );
  }
}

export function resolveOriginalXdgPaths(
  sourceEnv: Readonly<Record<string, string | undefined>>,
  homeDir: string,
): OriginalXdgPaths {
  const effectiveHome = readNonEmptyEnv(sourceEnv, "HOME") ?? homeDir;
  return {
    configHome:
      readNonEmptyEnv(sourceEnv, "XDG_CONFIG_HOME") ??
      join(effectiveHome, ".config"),
    dataHome:
      readNonEmptyEnv(sourceEnv, "XDG_DATA_HOME") ??
      join(effectiveHome, ".local", "share"),
    stateHome:
      readNonEmptyEnv(sourceEnv, "XDG_STATE_HOME") ??
      join(effectiveHome, ".local", "state"),
  };
}

export function buildIsolatedHcEnv(
  isolation: PracticeIsolationEnv,
  sourceEnv: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value !== undefined && !SCRUBBED_HC_ENV_KEYS.has(key)) {
      result[key] = value;
    }
  }
  result["HC_SESSION"] = isolation.hcSession;
  result["XDG_CONFIG_HOME"] = isolation.hcXdgConfigHome;
  result["XDG_DATA_HOME"] = isolation.hcXdgDataHome;
  result["XDG_STATE_HOME"] = isolation.hcXdgStateHome;
  result["XDG_RUNTIME_DIR"] = isolation.hcXdgRuntimeDir;
  result["ORCA_HOME"] = isolation.orcaHome;
  return result;
}

export function assertIsolatedHcEnv(
  env: Readonly<Record<string, string | undefined>>,
  isolation: PracticeIsolationEnv,
): void {
  if (env["HC_TERMINAL_ID"] !== undefined) {
    throw new Error(
      "Isolation violation: HC_TERMINAL_ID must be stripped before invoking isolated hc.",
    );
  }
  if (env["HC_SOCKET"] !== undefined) {
    throw new Error(
      "Isolation violation: HC_SOCKET must be stripped before invoking isolated hc.",
    );
  }
  const session = env["HC_SESSION"];
  if (
    session === undefined ||
    !session.startsWith(PRACTICE_SESSION_PREFIX) ||
    session !== isolation.hcSession
  ) {
    throw new Error(
      `Isolation violation: HC_SESSION must match practice session "${isolation.hcSession}".`,
    );
  }
  const runtimeDir = env["XDG_RUNTIME_DIR"];
  const stateDir = env["XDG_STATE_HOME"];
  const runtimeSafe =
    runtimeDir !== undefined &&
    resolve(runtimeDir) === resolve(isolation.hcXdgRuntimeDir) &&
    (isPathInsideDir(runtimeDir, isolation.rootDir) ||
      resolve(runtimeDir).endsWith(`/${isolation.hcSession}`));
  if (
    !runtimeSafe ||
    stateDir === undefined ||
    !isPathInsideDir(stateDir, isolation.rootDir)
  ) {
    throw new Error(
      `Isolation violation: hc XDG runtime/state dirs must match isolated practice paths for "${isolation.rootDir}".`,
    );
  }
}

export function getManifestPath(rootDir: string): string {
  return join(resolve(rootDir), PRACTICE_MANIFEST_FILE_NAME);
}

export function getEnvScriptPath(rootDir: string): string {
  return join(resolve(rootDir), PRACTICE_ENV_FILE_NAME);
}
