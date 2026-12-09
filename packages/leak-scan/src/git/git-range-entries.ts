import { decodeBytesToScanLines, detectBinaryBytes } from "../shared/binary-text.ts";
import {
  captureReadOnlyGitBuffer,
  captureReadOnlyGitText,
  formatGitFailure,
} from "./git-command.ts";
import {
  formatPathToken,
  isZeroSha,
  type ScanSourceLine,
  type ScanVirtualFile,
} from "../shared/types.ts";

export interface GitRangeLimits {
  readonly maxCommits?: number;
  readonly maxFileBytes?: number;
  readonly maxTotalBytes?: number;
}

export interface GitTagInput {
  readonly refName: string;
  readonly sha: string;
}

export interface ExtractedGitChangedFile {
  readonly status: "A" | "M" | "R" | "C" | "D" | "T";
  readonly oldPath?: string;
  readonly path: string;
  readonly oldMode: string;
  readonly newMode: string;
  readonly blobSha?: string;
  readonly sizeBytes?: number;
  readonly isBinary?: boolean;
  readonly bytes?: Buffer;
}

export interface ExtractedGitCommit {
  readonly sha: string;
  readonly shortSha: string;
  readonly parents: readonly string[];
  readonly authorName: string;
  readonly authorEmail: string;
  readonly committerName: string;
  readonly committerEmail: string;
  readonly message: string;
  readonly changedFiles: readonly ExtractedGitChangedFile[];
}

export interface ExtractedGitTag {
  readonly refName: string;
  readonly sha: string;
  readonly content: string;
}

export type GitRangeExtractFailure = {
  readonly ok: false;
  readonly code: "invalid_git" | "git_error" | "limit_exceeded";
  readonly limitKind?: "max_commits" | "max_file_bytes" | "max_total_bytes";
  readonly message: string;
};

export type GitRangeExtractOutcome =
  | {
      readonly ok: true;
      readonly commits: readonly ExtractedGitCommit[];
      readonly tags: readonly ExtractedGitTag[];
      readonly virtualFiles: readonly ScanVirtualFile[];
      readonly totalFileBytes: number;
    }
  | GitRangeExtractFailure;

export interface RawDiffEntry {
  readonly status: "A" | "M" | "R" | "C" | "D" | "T";
  readonly oldMode: string;
  readonly newMode: string;
  readonly newSha: string;
  readonly oldPath?: string;
  readonly path: string;
}

export interface GitRangeCtx {
  readonly gitBin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

function normalizeStatusCode(raw: string): "A" | "M" | "R" | "C" | "D" | "T" {
  const ch = raw[0];
  if (ch === "A" || ch === "M" || ch === "R" || ch === "C" || ch === "D" || ch === "T") {
    return ch;
  }
  return "M";
}

export function parseRawDiffTreeZ(output: string): readonly RawDiffEntry[] {
  const tokens = output.split("\0");
  const entries: RawDiffEntry[] = [];
  for (let i = 0; i < tokens.length; ) {
    const header = tokens[i] ?? "";
    if (!header.startsWith(":")) {
      i += 1;
      continue;
    }
    const parts = header.slice(1).split(" ");
    const oldMode = parts[0] ?? "";
    const newMode = parts[1] ?? "";
    const newSha = parts[3] ?? "";
    const status = normalizeStatusCode(parts[4] ?? "M");
    const firstPath = tokens[i + 1];
    if (firstPath === undefined) break;

    if (status === "R" || status === "C") {
      const secondPath = tokens[i + 2];
      if (secondPath === undefined) break;
      entries.push({ status, oldMode, newMode, newSha, oldPath: firstPath, path: secondPath });
      i += 3;
    } else {
      entries.push({ status, oldMode, newMode, newSha, path: firstPath });
      i += 2;
    }
  }
  return entries;
}

export function buildCommitMetaVirtualFile(
  commit: ExtractedGitCommit,
  commitIndex: number,
): ScanVirtualFile | null {
  const scope = `commit #${String(commitIndex)} (${commit.shortSha})`;
  const lines: ScanSourceLine[] = [];
  if (commit.authorName.length > 0 || commit.authorEmail.length > 0) {
    lines.push({
      location: `${scope}, author`,
      text: `${commit.authorName} <${commit.authorEmail}>`,
    });
  }
  if (commit.committerName.length > 0 || commit.committerEmail.length > 0) {
    lines.push({
      location: `${scope}, committer`,
      text: `${commit.committerName} <${commit.committerEmail}>`,
    });
  }
  for (const [idx, line] of commit.message.split("\n").entries()) {
    if (line.trim().length > 0) {
      lines.push({
        location: `${scope}, message line ${String(idx + 1)}`,
        text: line,
      });
    }
  }
  return lines.length > 0
    ? { locationPrefix: `${scope} metadata`, safeLocationPrefix: `${scope} metadata`, lines }
    : null;
}

async function readBlobSize(ctx: GitRangeCtx, blobSha: string): Promise<number | null> {
  const res = await captureReadOnlyGitText(ctx.gitBin, ["cat-file", "-s", blobSha], ctx.cwd, ctx.env);
  if (res.exitCode !== 0) return null;
  const parsed = Number.parseInt(res.stdout.trim(), 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function checkBlobLimits(
  blobSha: string,
  sizeBytes: number,
  limits: GitRangeLimits,
  totalBytesRef: { value: number },
): GitRangeExtractFailure | null {
  if (limits.maxFileBytes !== undefined && sizeBytes > limits.maxFileBytes) {
    return {
      ok: false,
      code: "limit_exceeded",
      limitKind: "max_file_bytes",
      message: `blob ${blobSha.slice(0, 8)} exceeds maxFileBytes (${String(sizeBytes)} > ${String(limits.maxFileBytes)})`,
    };
  }
  totalBytesRef.value += sizeBytes;
  if (limits.maxTotalBytes !== undefined && totalBytesRef.value > limits.maxTotalBytes) {
    return {
      ok: false,
      code: "limit_exceeded",
      limitKind: "max_total_bytes",
      message: `total extracted bytes exceed maxTotalBytes (${String(totalBytesRef.value)} > ${String(limits.maxTotalBytes)})`,
    };
  }
  return null;
}

function pushOldRenamePathVirtualFile(
  scopePrefix: string,
  fileIndex: number,
  entry: RawDiffEntry,
  virtualFiles: ScanVirtualFile[],
): void {
  if (entry.oldPath === undefined || entry.oldPath === entry.path) return;
  const safeScope = `${scopePrefix}, file #${String(fileIndex)} renamed-from`;
  virtualFiles.push({
    relPath: entry.oldPath,
    locationPrefix: `${safeScope} (${formatPathToken(entry.oldPath)})`,
    safeLocationPrefix: safeScope,
    lines: [],
  });
}

function pushBlobVirtualFiles(
  scopePrefix: string,
  fileIndex: number,
  entry: RawDiffEntry,
  bytes: Buffer,
  virtualFiles: ScanVirtualFile[],
): void {
  const safeScope = `${scopePrefix}, file #${String(fileIndex)}`;
  const filePrefix = `${safeScope} (${formatPathToken(entry.path)})`;
  virtualFiles.push({
    relPath: entry.path,
    locationPrefix: filePrefix,
    safeLocationPrefix: safeScope,
    lines: decodeBytesToScanLines(bytes, filePrefix),
  });
  pushOldRenamePathVirtualFile(scopePrefix, fileIndex, entry, virtualFiles);
}

function buildMetadataOnlyChangedFile(
  scopePrefix: string,
  fileIndex: number,
  entry: RawDiffEntry,
  virtualFiles: ScanVirtualFile[],
): ExtractedGitChangedFile {
  if (entry.status !== "D") {
    const safeScope = `${scopePrefix}, file #${String(fileIndex)}`;
    virtualFiles.push({
      relPath: entry.path,
      locationPrefix: `${safeScope} (${formatPathToken(entry.path)})`,
      safeLocationPrefix: safeScope,
      lines: [],
    });
    pushOldRenamePathVirtualFile(scopePrefix, fileIndex, entry, virtualFiles);
  }
  return {
    status: entry.status,
    ...(entry.oldPath !== undefined ? { oldPath: entry.oldPath } : {}),
    path: entry.path,
    oldMode: entry.oldMode,
    newMode: entry.newMode,
  };
}

async function readCachedBlob(
  ctx: GitRangeCtx,
  blobSha: string,
  blobCache: Map<string, Buffer> | undefined,
): Promise<{ readonly ok: true; readonly bytes: Buffer } | GitRangeExtractFailure> {
  const cached = blobCache?.get(blobSha);
  if (cached !== undefined) return { ok: true, bytes: cached };
  const blobRes = await captureReadOnlyGitBuffer(
    ctx.gitBin,
    ["cat-file", "blob", blobSha],
    ctx.cwd,
    ctx.env,
  );
  if (blobRes.exitCode !== 0) {
    return {
      ok: false,
      code: "git_error",
      message: formatGitFailure("git cat-file blob", blobRes.exitCode, blobRes.stderr),
    };
  }
  blobCache?.set(blobSha, blobRes.stdout);
  return { ok: true, bytes: blobRes.stdout };
}

export async function extractSingleChangedEntry(params: {
  readonly ctx: GitRangeCtx;
  readonly scopePrefix: string;
  readonly fileIndex: number;
  readonly entry: RawDiffEntry;
  readonly limits: GitRangeLimits;
  readonly totalBytesRef: { value: number };
  readonly virtualFiles: ScanVirtualFile[];
  readonly blobCache?: Map<string, Buffer>;
}): Promise<
  | { readonly ok: true; readonly file: ExtractedGitChangedFile }
  | GitRangeExtractFailure
> {
  const { ctx, scopePrefix, fileIndex, entry, limits, totalBytesRef, virtualFiles } = params;
  const isReadableBlob =
    entry.status !== "D" &&
    entry.newMode !== "160000" &&
    !isZeroSha(entry.newSha) &&
    entry.newSha.length >= 40;
  if (!isReadableBlob) {
    return { ok: true, file: buildMetadataOnlyChangedFile(scopePrefix, fileIndex, entry, virtualFiles) };
  }

  const cachedBytes = params.blobCache?.get(entry.newSha);
  const sizeBytes =
    cachedBytes !== undefined ? cachedBytes.length : await readBlobSize(ctx, entry.newSha);
  if (sizeBytes === null) {
    return { ok: false, code: "git_error", message: `failed to read size of blob ${entry.newSha}` };
  }
  const limitErr = checkBlobLimits(entry.newSha, sizeBytes, limits, totalBytesRef);
  if (limitErr !== null) return limitErr;

  const blobRes = await readCachedBlob(ctx, entry.newSha, params.blobCache);
  if (!blobRes.ok) return blobRes;
  pushBlobVirtualFiles(scopePrefix, fileIndex, entry, blobRes.bytes, virtualFiles);
  return {
    ok: true,
    file: {
      status: entry.status,
      ...(entry.oldPath !== undefined ? { oldPath: entry.oldPath } : {}),
      path: entry.path,
      oldMode: entry.oldMode,
      newMode: entry.newMode,
      blobSha: entry.newSha,
      sizeBytes,
      isBinary: detectBinaryBytes(blobRes.bytes),
      bytes: blobRes.bytes,
    },
  };
}
