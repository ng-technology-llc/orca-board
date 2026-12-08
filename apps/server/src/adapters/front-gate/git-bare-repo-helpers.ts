import { spawn } from "node:child_process";
import { resolveNonShimGitBinary } from "@orca-board/leak-scan";

export interface GitRunResult {
  readonly code: number | null;
  readonly stdout: Buffer;
  readonly stderr: string;
}

const LFS_VERSION_PREFIX = "version https://git-lfs.github.com/spec/v1";
const LFS_OID_RE = /^oid sha256:[a-f0-9]{64}$/mu;
const DEFAULT_MAX_STDOUT_BYTES = 16 * 1024 * 1024;

export function runGitCommand(params: {
  readonly gitBin: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs: number;
  readonly stdinText?: string;
}): Promise<GitRunResult> {
  return new Promise<GitRunResult>((resolvePromise, rejectPromise) => {
    const resolvedGitBin = resolveNonShimGitBinary(params.gitBin, params.env);
    const child = spawn(
      resolvedGitBin,
      ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "protocol.file.allow=always", ...params.args],
      { cwd: params.cwd, env: params.env, stdio: [params.stdinText !== undefined ? "pipe" : "ignore", "pipe", "pipe"] },
    );
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, params.timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutBytes + chunk.length > DEFAULT_MAX_STDOUT_BYTES) { child.kill("SIGKILL"); return; }
      stdoutBytes += chunk.length;
      stdoutChunks.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => { if (stderrChunks.length < 16) stderrChunks.push(chunk); });
    child.on("error", (err: unknown) => { clearTimeout(timer); rejectPromise(err instanceof Error ? err : new Error(String(err))); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) { rejectPromise(new Error("git_timeout")); return; }
      resolvePromise({ code, stdout: Buffer.concat(stdoutChunks), stderr: Buffer.concat(stderrChunks).toString("utf8").trim() });
    });
    if (params.stdinText !== undefined && child.stdin !== null) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(params.stdinText);
    }
  });
}

export function parseBundleListHeads(stdoutText: string): readonly string[] {
  const refs: string[] = [];
  for (const rawLine of stdoutText.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const spaceIdx = line.indexOf(" ");
    if (spaceIdx > 0) refs.push(line.slice(spaceIdx + 1).trim());
  }
  return refs;
}

export function parseRemoteDefaultBranch(lsRemoteSymrefOut: string): string | null {
  for (const line of lsRemoteSymrefOut.split(/\r?\n/u)) {
    const match = /^ref:\s+refs\/heads\/([^\s\t]+)\s+HEAD$/u.exec(line.trim());
    if (match?.[1] !== undefined && match[1].length > 0) return match[1];
  }
  return null;
}

export function isLfsPointerBuffer(sample: Buffer | undefined): boolean {
  if (sample === undefined || sample.length === 0 || sample.length > 1024 || sample.includes(0)) {
    return false;
  }
  const text = sample.toString("utf8");
  return text.startsWith(LFS_VERSION_PREFIX) && LFS_OID_RE.test(text);
}
