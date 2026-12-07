import { randomBytes } from "node:crypto";
import { decodeBytesToScanLines, detectBinaryBytes, detectTextEncoding } from "./binary-text.ts";
import { parseDiffEntries, type DiffLocationFormatter } from "./diff-parser.ts";
import {
  captureReadOnlyGitBuffer,
  captureReadOnlyGitText,
  formatGitFailure,
  verifyGitBinary,
} from "./git-command.ts";
import { parseRawDiffTreeZ, type RawDiffEntry } from "./git-range-helpers.ts";
import {
  isZeroSha,
  type ScanSourceLine,
  type ScanVirtualFile,
} from "./types.ts";

export interface GitExecContext {
  readonly gitBin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export type ExtractFilesOutcome =
  | { readonly ok: true; readonly files: readonly ScanVirtualFile[] }
  | { readonly ok: false; readonly message: string };

export async function runGitTextOrError(
  ctx: GitExecContext,
  args: readonly string[],
  label: string,
): Promise<{ readonly ok: true; readonly stdout: string } | { readonly ok: false; readonly message: string }> {
  const res = await captureReadOnlyGitText(ctx.gitBin, args, ctx.cwd, ctx.env);
  if (res.exitCode !== 0) {
    return { ok: false, message: formatGitFailure(label, res.exitCode, res.stderr) };
  }
  return { ok: true, stdout: res.stdout };
}

function buildBlobVirtualFile(params: {
  readonly entry: RawDiffEntry;
  readonly bytes: Buffer;
  readonly locationPrefix: string;
  readonly safeLocationPrefix: string;
  readonly diffFormatter?: DiffLocationFormatter;
}): ScanVirtualFile {
  const { entry, bytes, locationPrefix, safeLocationPrefix, diffFormatter } = params;
  const prefix =
    diffFormatter !== undefined
      ? diffFormatter.filePrefix(locationPrefix, entry.path)
      : `${locationPrefix}file ${entry.path}`;
  const formatLine =
    diffFormatter !== undefined
      ? (line: number): string => diffFormatter.fileLine(locationPrefix, entry.path, line)
      : undefined;
  return {
    relPath: entry.path,
    locationPrefix: prefix,
    ...(safeLocationPrefix.length > 0 ? { safeLocationPrefix } : {}),
    lines: decodeBytesToScanLines(
      bytes,
      prefix,
      formatLine !== undefined ? { formatLine } : undefined,
    ),
  };
}

async function appendNonUtf8BlobFiles(params: {
  readonly ctx: GitExecContext;
  readonly rawDiffZ: string;
  readonly locationPrefix: string;
  readonly safeLocationPrefix: string;
  readonly diffFormatter?: DiffLocationFormatter;
  readonly files: ScanVirtualFile[];
}): Promise<string | null> {
  for (const entry of parseRawDiffTreeZ(params.rawDiffZ)) {
    if (entry.status === "D" || entry.newMode === "160000" || isZeroSha(entry.newSha)) {
      continue;
    }
    const blobRes = await captureReadOnlyGitBuffer(
      params.ctx.gitBin,
      ["cat-file", "blob", entry.newSha],
      params.ctx.cwd,
      params.ctx.env,
    );
    if (blobRes.exitCode !== 0) {
      return formatGitFailure("git cat-file blob", blobRes.exitCode, blobRes.stderr);
    }
    if (detectTextEncoding(blobRes.stdout) === "utf8" && !detectBinaryBytes(blobRes.stdout)) {
      continue;
    }
    params.files.push(
      buildBlobVirtualFile({
        entry,
        bytes: blobRes.stdout,
        locationPrefix: params.locationPrefix,
        safeLocationPrefix: params.safeLocationPrefix,
        ...(params.diffFormatter !== undefined ? { diffFormatter: params.diffFormatter } : {}),
      }),
    );
  }
  return null;
}

export async function extractGitStagedFiles(
  params: GitExecContext & { readonly diffFormatter?: DiffLocationFormatter },
): Promise<ExtractFilesOutcome> {
  const gitErr = await verifyGitBinary(params.gitBin, params.cwd, params.env);
  if (gitErr !== null) return { ok: false, message: gitErr };

  const [diffRes, rawRes] = await Promise.all([
    runGitTextOrError(
      params,
      [
        "-c", "core.quotepath=false",
        "-c", "diff.noprefix=false",
        "diff", "--cached", "-a", "--no-color", "--no-ext-diff", "--no-textconv", "--unified=0", "--no-renames",
      ],
      "git diff --cached",
    ),
    runGitTextOrError(
      params,
      ["diff", "--cached", "--raw", "-z", "--no-renames"],
      "git diff --cached --raw",
    ),
  ]);
  if (!diffRes.ok) return diffRes;
  if (!rawRes.ok) return rawRes;

  const files = [...parseDiffEntries(diffRes.stdout, "", params.diffFormatter)];
  const blobErr = await appendNonUtf8BlobFiles({
    ctx: params,
    rawDiffZ: rawRes.stdout,
    locationPrefix: "",
    safeLocationPrefix: "",
    ...(params.diffFormatter !== undefined ? { diffFormatter: params.diffFormatter } : {}),
    files,
  });
  if (blobErr !== null) return { ok: false, message: blobErr };
  return { ok: true, files };
}

function parseCommitChunk(
  chunk: string,
  msgEndMarker: string,
  diffFormatter?: DiffLocationFormatter,
): { readonly fullSha: string; readonly shortSha: string; readonly files: readonly ScanVirtualFile[] } | null {
  const firstNl = chunk.indexOf("\n");
  if (firstNl === -1) return null;
  const fullSha = chunk.slice(0, firstNl).trim();
  const shortSha = fullSha.slice(0, 8);
  const bodyAndDiff = chunk.slice(firstNl + 1);
  const msgEndIdx = bodyAndDiff.indexOf(msgEndMarker);
  if (msgEndIdx === -1) return null;

  const headerAndMsg = bodyAndDiff.slice(0, msgEndIdx).split("\n");
  const authorLine = headerAndMsg[0] ?? "";
  const committerLine = headerAndMsg[1] ?? "";
  const msgLines = headerAndMsg.slice(2);

  const metaLines: ScanSourceLine[] = [];
  if (authorLine.trim().length > 0) {
    metaLines.push({ location: `commit ${shortSha}, author`, text: authorLine });
  }
  if (committerLine.trim().length > 0) {
    metaLines.push({ location: `commit ${shortSha}, committer`, text: committerLine });
  }
  for (const [idx, msgLine] of msgLines.entries()) {
    if (msgLine.trim().length > 0) {
      metaLines.push({
        location: `commit ${shortSha}, message line ${String(idx + 1)}`,
        text: msgLine,
      });
    }
  }

  const out: ScanVirtualFile[] = [];
  if (metaLines.length > 0) {
    out.push({
      locationPrefix: `commit ${shortSha} metadata`,
      safeLocationPrefix: `commit ${shortSha} metadata`,
      lines: metaLines,
    });
  }
  const diffText = bodyAndDiff.slice(msgEndIdx + msgEndMarker.length);
  out.push(...parseDiffEntries(diffText, `commit ${shortSha}, `, diffFormatter));
  return { fullSha, shortSha, files: out };
}

export async function extractGitCommitFiles(
  params: GitExecContext & {
    readonly revArgs: readonly string[];
    readonly diffFormatter?: DiffLocationFormatter;
  },
): Promise<ExtractFilesOutcome> {
  const nonce = randomBytes(16).toString("hex");
  const commitMarker = `\x1eORCA_COMMIT_${nonce}:`;
  const msgEndMarker = `\x1eORCA_MSG_END_${nonce}`;

  const res = await runGitTextOrError(
    params,
    [
      "-c", "core.quotepath=false",
      "-c", "diff.noprefix=false",
      "log", "-p", "-a", "--cc", "--root", "--no-color", "--no-ext-diff", "--no-textconv",
      "--unified=0", "--no-renames",
      `--format=${commitMarker}%H%n%an <%ae>%n%cn <%ce>%n%B${msgEndMarker}`,
      ...params.revArgs,
    ],
    "git log",
  );
  if (!res.ok) return res;

  const files: ScanVirtualFile[] = [];
  for (const chunk of res.stdout.split(commitMarker)) {
    if (chunk.length === 0) continue;
    const parsed = parseCommitChunk(chunk, msgEndMarker, params.diffFormatter);
    if (parsed === null) continue;
    files.push(...parsed.files);

    const rawTree = await runGitTextOrError(
      params,
      ["diff-tree", "-r", "--root", "--no-commit-id", "-m", "-M", "-z", parsed.fullSha],
      "git diff-tree",
    );
    if (!rawTree.ok) return rawTree;
    const blobErr = await appendNonUtf8BlobFiles({
      ctx: params,
      rawDiffZ: rawTree.stdout,
      locationPrefix: `commit ${parsed.shortSha}, `,
      safeLocationPrefix: `commit ${parsed.shortSha}`,
      ...(params.diffFormatter !== undefined ? { diffFormatter: params.diffFormatter } : {}),
      files,
    });
    if (blobErr !== null) return { ok: false, message: blobErr };
  }
  return { ok: true, files };
}
