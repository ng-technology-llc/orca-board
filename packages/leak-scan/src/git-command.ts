import { spawn } from "node:child_process";
import { formatUnknownError } from "./types.ts";

const ALLOWED_READONLY_GIT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "--version",
  "cat-file",
  "config",
  "diff",
  "diff-tree",
  "log",
  "ls-tree",
  "rev-list",
  "rev-parse",
]);

function findGitSubcommand(args: readonly string[]): {
  readonly subcommand: string | null;
  readonly rest: readonly string[];
} {
  for (let i = 0; i < args.length; ) {
    const arg = args[i] ?? "";
    if (arg === "-c" || arg === "-C" || arg === "--git-dir" || arg === "--work-tree") {
      i += 2;
      continue;
    }
    if (arg.startsWith("--git-dir=") || arg.startsWith("--work-tree=")) {
      i += 1;
      continue;
    }
    return { subcommand: arg, rest: args.slice(i + 1) };
  }
  return { subcommand: null, rest: [] };
}

export function assertReadOnlyGitArgs(args: readonly string[]): void {
  const { subcommand, rest } = findGitSubcommand(args);
  if (subcommand === null || !ALLOWED_READONLY_GIT_SUBCOMMANDS.has(subcommand)) {
    throw new Error(
      `Disallowed git subcommand in leak-scan: ${subcommand ?? "(none)"}`,
    );
  }
  if (subcommand === "config" && !rest.includes("--get")) {
    throw new Error("Disallowed git config operation in leak-scan: only --get is permitted");
  }
}

export interface GitCommandBufferResult {
  readonly exitCode: number;
  readonly stdout: Buffer;
  readonly stderr: string;
}

export interface GitCommandTextResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export function captureReadOnlyGitBuffer(
  gitBin: string,
  args: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<GitCommandBufferResult> {
  assertReadOnlyGitArgs(args);
  const { subcommand } = findGitSubcommand(args);
  const hardenedArgs =
    subcommand === "--version"
      ? [...args]
      : ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args];

  return new Promise((resolvePromise) => {
    const child = spawn(gitBin, hardenedArgs, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => stdoutChunks.push(c));
    child.stderr.on("data", (c: Buffer) => stderrChunks.push(c));
    child.on("error", (err: unknown) => {
      resolvePromise({
        exitCode: 1,
        stdout: Buffer.alloc(0),
        stderr: formatUnknownError(err),
      });
    });
    child.on("close", (code) => {
      resolvePromise({
        exitCode: code ?? 1,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

export async function captureReadOnlyGitText(
  gitBin: string,
  args: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<GitCommandTextResult> {
  const res = await captureReadOnlyGitBuffer(gitBin, args, cwd, env);
  return {
    exitCode: res.exitCode,
    stdout: res.stdout.toString("utf8"),
    stderr: res.stderr,
  };
}

export function formatGitFailure(cmd: string, exitCode: number, stderr: string): string {
  const detail = stderr.trim().replace(/\r?\n/g, " | ").slice(0, 300);
  return detail.length > 0
    ? `${cmd} failed (${detail})`
    : `${cmd} failed (exit code ${String(exitCode)})`;
}

export async function verifyGitBinary(
  gitBin: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string | null> {
  const res = await captureReadOnlyGitText(gitBin, ["--version"], cwd, env);
  if (res.exitCode !== 0 || !/^git version\b/i.test(res.stdout.trim())) {
    return "invalid git executable (--version probe failed)";
  }
  return null;
}
