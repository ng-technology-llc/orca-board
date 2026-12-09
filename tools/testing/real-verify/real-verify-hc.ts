import { spawn } from "node:child_process";
import {
  HC_SESSION_ENV,
  HC_SOCKET_ENV,
  HC_TERMINAL_SOCKET_ENV,
  ORCA_HC_BIN_ENV,
  REAL_VERIFY_HC_SESSION_PREFIX,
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
