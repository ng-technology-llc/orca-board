import { spawn } from "node:child_process";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseJson } from "@orca-board/contract";
import {
  DEFAULT_GITLEAKS_CONFIG_TOML,
  DEFAULT_GITLEAKS_TIMEOUT_MS,
  GITLEAKS_LEAK_EXIT_CODE,
  GitleaksReportSchema,
  formatUnknownError,
  getErrorCode,
  type GitleaksScanOutcome,
} from "../shared/types.ts";

const GITLEAKS_IGNORE_ALLOW_FLAG = "--ignore-gitleaks-allow";

export interface GitleaksSpawnParams {
  readonly subcommand: "stdin" | "dir";
  readonly targetDir?: string;
  readonly mode: "default" | "private";
  readonly configPath?: string;
  readonly input?: Buffer;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin?: string;
  readonly timeoutMs?: number;
}

function buildGitleaksCommand(params: GitleaksSpawnParams):
  | { readonly ok: true; readonly args: string[]; readonly childEnv: Record<string, string | undefined> }
  | { readonly ok: false; readonly outcome: GitleaksScanOutcome } {
  const args = [
    params.subcommand,
    "--redact",
    "--no-banner",
    GITLEAKS_IGNORE_ALLOW_FLAG,
    "--exit-code",
    String(GITLEAKS_LEAK_EXIT_CODE),
    "--report-format",
    "json",
    "--report-path",
    "-",
  ];
  const childEnv: Record<string, string | undefined> = { ...params.env };
  delete childEnv["GITLEAKS_CONFIG"];
  delete childEnv["GITLEAKS_CONFIG_TOML"];

  if (params.mode === "default") {
    if (params.configPath !== undefined && params.configPath.length > 0) {
      args.push("--config", resolve(params.configPath));
    } else {
      childEnv["GITLEAKS_CONFIG_TOML"] = DEFAULT_GITLEAKS_CONFIG_TOML;
    }
  } else if (params.configPath !== undefined && params.configPath.length > 0) {
    args.push("--config", resolve(params.configPath));
  } else {
    return {
      ok: false,
      outcome: { kind: "error", message: "missing private gitleaks config path" },
    };
  }
  return { ok: true, args, childEnv };
}

function interpretGitleaksClose(
  code: number | null,
  signal: NodeJS.Signals | null,
  stdoutChunks: readonly Buffer[],
  stderrChunks: readonly Buffer[],
): GitleaksScanOutcome {
  const stdoutText = Buffer.concat(stdoutChunks).toString("utf8").trim();
  if (code === 0) {
    try {
      const parsed = parseJson(stdoutText, GitleaksReportSchema);
      return parsed.length === 0 ? { kind: "clean" } : { kind: "leaks", findings: parsed };
    } catch (err: unknown) {
      return {
        kind: "error",
        message: `gitleaks exited 0 without valid JSON report (${formatUnknownError(err)})`,
      };
    }
  }
  if (code === GITLEAKS_LEAK_EXIT_CODE) {
    try {
      const findings = parseJson(stdoutText, GitleaksReportSchema);
      return findings.length > 0
        ? { kind: "leaks", findings }
        : { kind: "error", message: "gitleaks reported leaks exit code with empty findings" };
    } catch (err: unknown) {
      return {
        kind: "error",
        message: `failed to parse gitleaks JSON output (${formatUnknownError(err)})`,
      };
    }
  }
  const stderrText = Buffer.concat(stderrChunks).toString("utf8").trim();
  const detail =
    stderrText.length > 0
      ? stderrText.replace(/\r?\n/g, " | ").slice(0, 300)
      : signal !== null
        ? `signal ${signal}`
        : `exit code ${String(code)}`;
  return { kind: "error", message: `gitleaks failed (${detail})` };
}

function runSpawnedGitleaks(params: {
  readonly bin: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly subcommand: "stdin" | "dir";
  readonly input?: Buffer;
  readonly timeoutMs: number;
}): Promise<GitleaksScanOutcome> {
  return new Promise<GitleaksScanOutcome>((resolvePromise) => {
    let settled = false;
    const finish = (outcome: GitleaksScanOutcome): void => {
      if (!settled) {
        settled = true;
        resolvePromise(outcome);
      }
    };
    const child = spawn(params.bin, params.args, {
      cwd: params.cwd,
      env: params.env,
      stdio: [params.subcommand === "stdin" ? "pipe" : "ignore", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({
        kind: "error",
        message: `gitleaks timed out after ${String(params.timeoutMs / 1000)}s`,
      });
    }, params.timeoutMs);

    child.stdout?.on("data", (c: Buffer) => stdoutChunks.push(c));
    child.stderr?.on("data", (c: Buffer) => stderrChunks.push(c));
    child.on("error", (err: unknown) => {
      clearTimeout(timer);
      finish(
        getErrorCode(err) === "ENOENT"
          ? { kind: "missing_binary" }
          : { kind: "error", message: `failed to spawn gitleaks: ${formatUnknownError(err)}` },
      );
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (!settled) {
        finish(interpretGitleaksClose(code, signal, stdoutChunks, stderrChunks));
      }
    });
    if (params.subcommand === "stdin" && child.stdin !== null) {
      child.stdin.on("error", () => {
        // Ignore EPIPE when child exits early; close handler reports outcome.
      });
      child.stdin.end(params.input ?? Buffer.alloc(0));
    }
  });
}

export async function spawnGitleaksProcess(
  params: GitleaksSpawnParams,
): Promise<GitleaksScanOutcome> {
  const cmd = buildGitleaksCommand(params);
  if (!cmd.ok) return cmd.outcome;

  let runCwd: string;
  let ownedTempCwd: string | null = null;
  if (params.subcommand === "dir") {
    if (params.targetDir === undefined) {
      return { kind: "error", message: "missing targetDir for gitleaks dir" };
    }
    cmd.args.push(".");
    runCwd = params.targetDir;
  } else {
    ownedTempCwd = await mkdtemp(join(tmpdir(), "orca-gl-cwd-"));
    await chmod(ownedTempCwd, 0o700);
    runCwd = ownedTempCwd;
  }

  try {
    return await runSpawnedGitleaks({
      bin: params.gitleaksBin ?? "gitleaks",
      args: cmd.args,
      cwd: runCwd,
      env: cmd.childEnv,
      subcommand: params.subcommand,
      ...(params.input !== undefined ? { input: params.input } : {}),
      timeoutMs: params.timeoutMs ?? DEFAULT_GITLEAKS_TIMEOUT_MS,
    });
  } finally {
    if (ownedTempCwd !== null) {
      await rm(ownedTempCwd, { recursive: true, force: true });
    }
  }
}

export function runGitleaksStdin(params: {
  readonly mode: "default" | "private";
  readonly configPath?: string;
  readonly input: Buffer;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin?: string;
  readonly timeoutMs?: number;
}): Promise<GitleaksScanOutcome> {
  return spawnGitleaksProcess({ subcommand: "stdin", ...params });
}
