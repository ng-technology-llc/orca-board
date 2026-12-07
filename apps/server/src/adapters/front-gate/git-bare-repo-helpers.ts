import { spawn } from "node:child_process";
import type { BareCommitFileChange, ScanLabeledLine } from "./outbound-types.ts";

export interface GitRunResult {
  readonly code: number | null;
  readonly stdout: Buffer;
  readonly stderr: string;
}

const ZERO_SHA = "0000000000000000000000000000000000000000";
const LFS_VERSION_PREFIX = "version https://git-lfs.github.com/spec/v1";
const LFS_OID_RE = /^oid sha256:[a-f0-9]{64}$/mu;

export function runGitCommand(params: {
  readonly gitBin: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs: number;
}): Promise<GitRunResult> {
  return new Promise<GitRunResult>((resolvePromise, rejectPromise) => {
    const child = spawn(
      params.gitBin,
      ["-c", "core.hooksPath=/dev/null", "-c", "protocol.file.allow=always", ...params.args],
      {
        cwd: params.cwd,
        env: params.env,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, params.timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.on("error", (err: unknown) => {
      clearTimeout(timer);
      rejectPromise(err instanceof Error ? err : new Error(String(err)));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        rejectPromise(new Error("git command timed out"));
        return;
      }
      resolvePromise({
        code,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks).toString("utf8").trim(),
      });
    });
  });
}

export function parseBundleListHeads(stdoutText: string): readonly string[] {
  const refs: string[] = [];
  for (const rawLine of stdoutText.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const spaceIdx = line.indexOf(" ");
    if (spaceIdx > 0) {
      refs.push(line.slice(spaceIdx + 1).trim());
    }
  }
  return refs;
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
      entries.push({ mode: newMode, blobSha: newSha, status, path: targetPath });
    }
    i += isRenameOrCopy ? 3 : 2;
  }
  return entries;
}

export async function inspectRawDiffEntries(params: {
  readonly gitBin: string;
  readonly bareRepoDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs: number;
  readonly entries: readonly RawDiffEntry[];
}): Promise<readonly BareCommitFileChange[]> {
  const results: BareCommitFileChange[] = [];
  const seen = new Set<string>();

  for (const entry of params.entries) {
    const dedupKey = `${entry.path}::${entry.mode}::${entry.blobSha}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    if (entry.status.startsWith("D") || entry.blobSha === ZERO_SHA || entry.mode === "160000") {
      results.push({
        mode: entry.mode,
        path: entry.path,
        status: entry.status,
        sizeBytes: 0,
        isBinary: false,
        isLfsPointer: false,
      });
      continue;
    }

    const sizeRes = await runGitCommand({
      gitBin: params.gitBin,
      args: ["-C", params.bareRepoDir, "cat-file", "-s", entry.blobSha],
      cwd: params.bareRepoDir,
      env: params.env,
      timeoutMs: params.timeoutMs,
    });
    const sizeBytes =
      sizeRes.code === 0 ? Number.parseInt(sizeRes.stdout.toString("utf8").trim(), 10) : 0;

    const blobRes = await runGitCommand({
      gitBin: params.gitBin,
      args: ["-C", params.bareRepoDir, "cat-file", "-p", entry.blobSha],
      cwd: params.bareRepoDir,
      env: params.env,
      timeoutMs: params.timeoutMs,
    });
    const sample = blobRes.stdout.subarray(0, 8192);
    const isBinary = sample.includes(0);
    const isLfsPointer = sizeBytes <= 1024 && isLfsPointerBuffer(sample);

    results.push({
      mode: entry.mode,
      path: entry.path,
      status: entry.status,
      sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : 0,
      isBinary,
      isLfsPointer,
    });
  }
  return results;
}

const HUNK_HEADER_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u;

export function parseCommitDiffAddedLines(
  shortSha: string,
  diffText: string,
): readonly ScanLabeledLine[] {
  const out: ScanLabeledLine[] = [];
  let currentFile = "unknown";
  let currentLine = 0;

  for (const line of diffText.split(/\r?\n/u)) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6);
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
        location: `commit:${shortSha}:${currentFile}:${String(currentLine)}`,
        text: line.slice(1),
      });
      currentLine += 1;
    }
  }
  return out;
}
