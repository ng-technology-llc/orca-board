import { spawn } from "node:child_process";
import { chmod, lstat, mkdir, readlink, realpath, rm } from "node:fs/promises";
import { basename, dirname, sep } from "node:path";
import {
  HC_SESSION_ENV,
  HC_SOCKET_ENV,
  HC_TERMINAL_SOCKET_ENV,
  ORCA_HC_BIN_ENV,
  REAL_VERIFY_HC_SESSION_PREFIX,
  REAL_VERIFY_RUNTIME_DIR_PREFIX,
  REAL_VERIFY_RUNTIME_DIR_ROOT,
  readNonEmptyEnv,
} from "@orca-board/host-runtime";
import type { RealVerifyPlan } from "./real-verify-plan.ts";

// Bounded wait for `hc server stop` during --clean: enough for a busy herdr-core
// instance to shut down cleanly while still failing clearly before caller timeouts.
export const HC_STOP_TIMEOUT_MS = 10_000;

export type HcStopResult =
  | { readonly kind: "stopped" }
  | { readonly kind: "skipped"; readonly hcBin: string }
  | { readonly kind: "failed"; readonly exitCode: number; readonly reason: string };

function isErrorCode(err: unknown, code: string): boolean {
  return err instanceof Error && "code" in err && err.code === code;
}

export type RuntimeDirSafetyCheck =
  | { readonly ok: true; readonly exists: boolean }
  | { readonly ok: false; readonly reason: string };

async function readSymlinkLabel(linkPath: string): Promise<string> {
  try {
    return await readlink(linkPath);
  } catch (err: unknown) {
    if (err instanceof Error) return "<unreadable>";
    throw err;
  }
}

export async function assertSafeOwnedRuntimeDir(
  runtimeDir: string,
  expectedRoot: string = REAL_VERIFY_RUNTIME_DIR_ROOT,
): Promise<RuntimeDirSafetyCheck> {
  if (
    dirname(runtimeDir) !== expectedRoot ||
    !basename(runtimeDir).startsWith(REAL_VERIFY_RUNTIME_DIR_PREFIX)
  ) {
    return {
      ok: false,
      reason: `Refused runtime dir "${runtimeDir}": outside ${expectedRoot}/${REAL_VERIFY_RUNTIME_DIR_PREFIX}*.`,
    };
  }
  const realRoot = await realpath(expectedRoot);
  let dirStat;
  try {
    dirStat = await lstat(runtimeDir);
  } catch (err: unknown) {
    if (isErrorCode(err, "ENOENT")) return { ok: true, exists: false };
    throw err;
  }
  if (dirStat.isSymbolicLink()) {
    const target = await readSymlinkLabel(runtimeDir);
    return {
      ok: false,
      reason: `Refused runtime dir "${runtimeDir}": symbolic link (symlink -> "${target}").`,
    };
  }
  if (!dirStat.isDirectory()) {
    return { ok: false, reason: `Refused runtime dir "${runtimeDir}": not a directory.` };
  }
  if (typeof process.getuid === "function" && dirStat.uid !== process.getuid()) {
    return {
      ok: false,
      reason: `Refused runtime dir "${runtimeDir}": owned by another user (uid ${String(dirStat.uid)}).`,
    };
  }
  const realTarget = await realpath(runtimeDir);
  if (dirname(realTarget) !== realRoot || !realTarget.startsWith(`${realRoot}${sep}`)) {
    return {
      ok: false,
      reason: `Refused runtime dir "${runtimeDir}": resolved path "${realTarget}" is outside "${realRoot}".`,
    };
  }
  return { ok: true, exists: true };
}

export async function ensureSafeOwnedRuntimeDir(
  runtimeDir: string,
  expectedRoot: string = REAL_VERIFY_RUNTIME_DIR_ROOT,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  const before = await assertSafeOwnedRuntimeDir(runtimeDir, expectedRoot);
  if (!before.ok) return before;
  if (!before.exists) {
    await mkdir(runtimeDir, { recursive: true, mode: 0o700 });
    await chmod(runtimeDir, 0o700);
  }
  const after = await assertSafeOwnedRuntimeDir(runtimeDir, expectedRoot);
  return after.ok ? { ok: true } : after;
}

export async function cleanSafeOwnedRuntimeDir(
  runtimeDir: string,
  expectedRoot: string = REAL_VERIFY_RUNTIME_DIR_ROOT,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  const check = await assertSafeOwnedRuntimeDir(runtimeDir, expectedRoot);
  if (!check.ok) return check;
  if (check.exists) {
    await rm(runtimeDir, { recursive: true, force: true });
  }
  return { ok: true };
}

export function assertSafeHcStopEnv(
  plan: Pick<RealVerifyPlan, "hcSession" | "verifyEnv">,
): string | null {
  const session = plan.verifyEnv[HC_SESSION_ENV];
  if (
    session === undefined ||
    session !== plan.hcSession ||
    session === "default" ||
    !session.startsWith(REAL_VERIFY_HC_SESSION_PREFIX)
  ) {
    return `refused to invoke hc with unsafe ${HC_SESSION_ENV}="${String(session)}"`;
  }
  if (
    plan.verifyEnv[HC_SOCKET_ENV] !== undefined ||
    plan.verifyEnv[HC_TERMINAL_SOCKET_ENV] !== undefined
  ) {
    return `refused to invoke hc while ${HC_SOCKET_ENV} or ${HC_TERMINAL_SOCKET_ENV} is set`;
  }
  return null;
}

export function resolveHcStopClose(
  code: number | null,
  signal: NodeJS.Signals | null,
  timedOut: boolean,
  stderrText: string,
): HcStopResult {
  if (timedOut) {
    return {
      kind: "failed",
      exitCode: 1,
      reason: `timed out after ${String(HC_STOP_TIMEOUT_MS)}ms`,
    };
  }
  if (code === 0) {
    return { kind: "stopped" };
  }
  const status =
    code !== null ? `exit code ${String(code)}` : `signal ${signal ?? "unknown"}`;
  const detail = stderrText.trim();
  return {
    kind: "failed",
    exitCode: code ?? (signal !== null ? 128 : 1),
    reason: detail.length > 0 ? `${status}: ${detail}` : status,
  };
}

export function stopHerdrCoreSession(
  plan: Pick<RealVerifyPlan, "hcSession" | "verifyEnv">,
): Promise<HcStopResult> {
  const unsafeReason = assertSafeHcStopEnv(plan);
  if (unsafeReason !== null) {
    return Promise.resolve({ kind: "failed", exitCode: 1, reason: unsafeReason });
  }
  const hcBin = readNonEmptyEnv(plan.verifyEnv, ORCA_HC_BIN_ENV) ?? "hc";
  return new Promise<HcStopResult>((resolvePromise) => {
    let settled = false;
    let timedOut = false;
    let stderrText = "";
    const timeoutSignal = AbortSignal.timeout(HC_STOP_TIMEOUT_MS);
    const finish = (result: HcStopResult): void => {
      if (settled) return;
      settled = true;
      timeoutSignal.removeEventListener("abort", onTimeout);
      resolvePromise(result);
    };
    const child = spawn(hcBin, ["server", "stop"], {
      cwd: process.cwd(),
      env: { ...plan.verifyEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const onTimeout = (): void => {
      timedOut = true;
      child.kill("SIGKILL");
    };
    timeoutSignal.addEventListener("abort", onTimeout, { once: true });
    child.stdout.resume();
    child.stderr.on("data", (chunk: Buffer) => {
      stderrText += chunk.toString("utf8");
    });
    child.once("error", (err) => {
      finish(
        isErrorCode(err, "ENOENT")
          ? { kind: "skipped", hcBin }
          : { kind: "failed", exitCode: 1, reason: err.message },
      );
    });
    child.once("close", (code, signal) => {
      finish(resolveHcStopClose(code, signal, timedOut, stderrText));
    });
  });
}
