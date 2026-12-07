import { spawn } from "node:child_process";
import { sha256Hex } from "@orca-board/contract";
import type { BareCommitFileChange, ScanLabeledLine } from "./outbound-types.ts";

export interface GitRunResult {
  readonly code: number | null;
  readonly stdout: Buffer;
  readonly stderr: string;
  readonly truncated?: boolean;
}

const ZERO_SHA = "0000000000000000000000000000000000000000";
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
  readonly maxStdoutBytes?: number;
}): Promise<GitRunResult> {
  const maxStdout = params.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES;
  return new Promise<GitRunResult>((resolvePromise, rejectPromise) => {
    const child = spawn(
      params.gitBin,
      ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "protocol.file.allow=always", ...params.args],
      { cwd: params.cwd, env: params.env, stdio: [params.stdinText !== undefined ? "pipe" : "ignore", "pipe", "pipe"] },
    );
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let truncated = false;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, params.timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutBytes + chunk.length > maxStdout) { truncated = true; child.kill("SIGKILL"); return; }
      stdoutBytes += chunk.length;
      stdoutChunks.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => { if (stderrChunks.length < 16) stderrChunks.push(chunk); });
    child.on("error", (err: unknown) => { clearTimeout(timer); rejectPromise(err instanceof Error ? err : new Error(String(err))); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) { rejectPromise(new Error("git_timeout")); return; }
      resolvePromise({ code, stdout: Buffer.concat(stdoutChunks), stderr: Buffer.concat(stderrChunks).toString("utf8").trim(), truncated });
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
    if (match?.[1] !== undefined && match[1].length > 0) {
      return match[1];
    }
  }
  return null;
}

function isLfsPointerBuffer(sample: Buffer): boolean {
  if (sample.includes(0)) return false;
  const text = sample.toString("utf8");
  return text.startsWith(LFS_VERSION_PREFIX) && LFS_OID_RE.test(text);
}

export interface RawDiffEntry {
  readonly mode: string;
  readonly blobSha: string;
  readonly status: string;
  readonly path: string;
  readonly oldPath?: string;
}

export function parseRawDiffTreeZ(stdoutBuf: Buffer): readonly RawDiffEntry[] {
  const parts = stdoutBuf.toString("utf8").split("\0");
  const entries: RawDiffEntry[] = [];
  let i = 0;
  while (i < parts.length) {
    const header = parts[i];
    if (header === undefined || !header.startsWith(":")) {
      i += 1;
      continue;
    }
    const tokens = header.slice(1).split(" ");
    const newMode = tokens[1] ?? "";
    const newSha = tokens[3] ?? ZERO_SHA;
    const status = tokens[4] ?? "";
    const firstPath = parts[i + 1] ?? "";
    const isRenameOrCopy = status.startsWith("R") || status.startsWith("C");
    const targetPath = isRenameOrCopy ? (parts[i + 2] ?? firstPath) : firstPath;
    if (targetPath.length > 0) {
      entries.push({
        mode: newMode,
        blobSha: newSha,
        status,
        path: targetPath,
        ...(isRenameOrCopy && firstPath.length > 0 && firstPath !== targetPath ? { oldPath: firstPath } : {}),
      });
    }
    i += isRenameOrCopy ? 3 : 2;
  }
  return entries;
}

export interface InspectDiffEntriesOutcome {
  readonly files: readonly BareCommitFileChange[];
  readonly bytesAdded: number;
  readonly limitExceeded: "single_file" | "total_size" | null;
}

async function inspectSingleDiffBlob(params: {
  readonly gitBin: string;
  readonly bareRepoDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs: number;
  readonly entry: RawDiffEntry;
  readonly maxSingleFileBytes: number;
  readonly remainingBytes: number;
}): Promise<
  | { readonly ok: true; readonly file: BareCommitFileChange; readonly sizeBytes: number }
  | { readonly ok: false; readonly limit: "single_file" | "total_size" }
> {
  const { entry } = params;
  const oldPathOpt = entry.oldPath !== undefined ? { oldPath: entry.oldPath } : {};
  if (entry.status.startsWith("D") || entry.blobSha === ZERO_SHA || entry.mode === "160000") {
    return {
      ok: true, sizeBytes: 0,
      file: { mode: entry.mode, path: entry.path, ...oldPathOpt, status: entry.status, sizeBytes: 0, isBinary: false, isLfsPointer: false },
    };
  }
  const sizeRes = await runGitCommand({
    gitBin: params.gitBin, args: ["-C", params.bareRepoDir, "cat-file", "-s", entry.blobSha],
    cwd: params.bareRepoDir, env: params.env, timeoutMs: params.timeoutMs,
  });
  const parsedSize = sizeRes.code === 0 ? Number.parseInt(sizeRes.stdout.toString("utf8").trim(), 10) : 0;
  const sizeBytes = Number.isFinite(parsedSize) && parsedSize >= 0 ? parsedSize : 0;
  if (sizeBytes > params.maxSingleFileBytes) return { ok: false, limit: "single_file" };
  if (sizeBytes > params.remainingBytes) return { ok: false, limit: "total_size" };

  const blobRes = await runGitCommand({
    gitBin: params.gitBin, args: ["-C", params.bareRepoDir, "cat-file", "-p", entry.blobSha],
    cwd: params.bareRepoDir, env: params.env, timeoutMs: params.timeoutMs,
    maxStdoutBytes: params.maxSingleFileBytes + 1024,
  });
  if (blobRes.truncated === true) return { ok: false, limit: "single_file" };
  return {
    ok: true, sizeBytes,
    file: {
      mode: entry.mode, path: entry.path, ...oldPathOpt, status: entry.status, sizeBytes,
      isBinary: blobRes.stdout.includes(0),
      isLfsPointer: sizeBytes <= 1024 && isLfsPointerBuffer(blobRes.stdout),
    },
  };
}

export async function inspectRawDiffEntries(params: {
  readonly gitBin: string;
  readonly bareRepoDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs: number;
  readonly entries: readonly RawDiffEntry[];
  readonly maxSingleFileBytes: number;
  readonly remainingTotalBytes: number;
}): Promise<InspectDiffEntriesOutcome> {
  const results: BareCommitFileChange[] = [];
  const seen = new Set<string>();
  let bytesAdded = 0;

  for (const entry of params.entries) {
    const dedupKey = `${entry.path}::${entry.oldPath ?? ""}::${entry.mode}::${entry.blobSha}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    const inspected = await inspectSingleDiffBlob({
      gitBin: params.gitBin, bareRepoDir: params.bareRepoDir, env: params.env, timeoutMs: params.timeoutMs,
      entry, maxSingleFileBytes: params.maxSingleFileBytes, remainingBytes: params.remainingTotalBytes - bytesAdded,
    });
    if (!inspected.ok) return { files: results, bytesAdded, limitExceeded: inspected.limit };
    bytesAdded += inspected.sizeBytes;
    results.push(inspected.file);
  }
  return { files: results, bytesAdded, limitExceeded: null };
}

const HUNK_HEADER_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u;

export function parseCommitDiffAddedLines(
  shortSha: string,
  diffText: string,
): readonly ScanLabeledLine[] {
  const out: ScanLabeledLine[] = [];
  let currentFileHash = "path#unknown";
  let currentLine = 0;

  for (const line of diffText.split(/\r?\n/u)) {
    if (line.startsWith("+++ b/")) {
      currentFileHash = `path#${sha256Hex(line.slice(6)).slice(0, 12)}`;
      continue;
    }
    if (line.startsWith("+++ ")) continue;
    const hunkMatch = HUNK_HEADER_RE.exec(line);
    if (hunkMatch?.[1] !== undefined) {
      currentLine = Number.parseInt(hunkMatch[1], 10);
      continue;
    }
    if (line.startsWith("+")) {
      out.push({
        location: `commit:${shortSha}:${currentFileHash}:${String(currentLine)}`,
        text: line.slice(1),
      });
      currentLine += 1;
    }
  }
  return out;
}
