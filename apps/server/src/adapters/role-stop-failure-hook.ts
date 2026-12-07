import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

export interface StopFailureSignalRecord {
  readonly error: string;
  readonly isQuotaExhausted: boolean;
  readonly recordedAt: string;
}

const QUOTA_STOP_ERRORS: ReadonlySet<string> = new Set(["rate_limit", "billing_error"]);

export async function parseStopFailureStdin(
  rawStdin: string,
  nowIso: string,
): Promise<StopFailureSignalRecord | null> {
  const trimmed = rawStdin.trim();
  if (trimmed.length === 0) return null;
  let obj: unknown;
  try {
    obj = await new Response(trimmed).json();
  } catch (err: unknown) {
    if (err instanceof Error) return null;
    throw err;
  }
  if (typeof obj !== "object" || obj === null || Array.isArray(obj) || !("error" in obj)) {
    return null;
  }
  const errCode = typeof obj.error === "string" ? obj.error.trim() : "";
  if (errCode.length === 0) return null;
  return {
    error: errCode.slice(0, 64),
    isQuotaExhausted: QUOTA_STOP_ERRORS.has(errCode),
    recordedAt: nowIso,
  };
}

export function readStopFailureSignalFile(
  filePath: string,
): StopFailureSignalRecord | null {
  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch (err: unknown) {
    if (err instanceof Error) return null;
    throw err;
  }
  const latestLine = content.trim().split(/\r?\n/u).at(-1);
  if (latestLine === undefined || latestLine.length === 0) return null;
  const [error, quotaFlag, recordedAt] = latestLine.split("\t");
  if (error === undefined || quotaFlag === undefined || recordedAt === undefined) return null;
  return { error, isQuotaExhausted: quotaFlag === "1", recordedAt };
}

function runStopFailureCliIfDirect(): void {
  const entryName = basename(process.argv[1] ?? "");
  if (entryName !== "stop-failure-hook.mts" && entryName !== "role-stop-failure-hook.ts") {
    return;
  }
  const signalPath = process.env["ORCA_ROLE_STOP_FAILURE_FILE"]?.trim();
  if (signalPath === undefined || signalPath.length === 0) return;
  let stdinText: string;
  try {
    stdinText = readFileSync(0, "utf8");
  } catch (err: unknown) {
    if (err instanceof Error) return;
    throw err;
  }
  parseStopFailureStdin(stdinText, new Date().toISOString()).then(
    (record) => {
      if (record === null) return;
      const payload = `${record.error}\t${record.isQuotaExhausted ? "1" : "0"}\t${record.recordedAt}\n`;
      writeFileSync(signalPath, payload, { encoding: "utf8", mode: 0o600 });
      chmodSync(signalPath, 0o600);
    },
    (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`stop-failure-hook error: ${message}\n`);
      process.exitCode = 1;
    },
  );
}

runStopFailureCliIfDirect();
