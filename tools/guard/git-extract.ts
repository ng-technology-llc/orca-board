import { randomBytes } from "node:crypto";
import { parseDiffEntries } from "./diff-parser.ts";
import { verifyGitBinary } from "./fs-binary.ts";
import {
  captureCommand,
  formatGitFailure,
  isZeroSha,
  type PrePushUpdate,
  type ScanSourceLine,
  type ScanVirtualFile,
} from "./types.ts";

interface GitExecContext {
  readonly gitBin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export type ExtractFilesOutcome =
  | { readonly ok: true; readonly files: readonly ScanVirtualFile[] }
  | { readonly ok: false; readonly message: string };

async function runGitOrError(
  ctx: GitExecContext,
  args: readonly string[],
  label: string,
): Promise<{ readonly ok: true; readonly stdout: string } | { readonly ok: false; readonly message: string }> {
  const res = await captureCommand(ctx.gitBin, args, ctx.cwd, ctx.env);
  if (res.exitCode !== 0) {
    return { ok: false, message: formatGitFailure(label, res.exitCode, res.stderr) };
  }
  return { ok: true, stdout: res.stdout };
}

export async function extractGitStagedFiles(
  params: GitExecContext,
): Promise<ExtractFilesOutcome> {
  const gitErr = await verifyGitBinary(params.gitBin, params.cwd, params.env);
  if (gitErr !== null) return { ok: false, message: gitErr };

  const res = await runGitOrError(
    params,
    [
      "-c", "core.quotepath=false",
      "-c", "diff.noprefix=false",
      "diff", "--cached", "-a", "--no-color", "--no-ext-diff", "--no-textconv", "--unified=0", "--no-renames",
    ],
    "git diff --cached",
  );
  if (!res.ok) return res;
  return { ok: true, files: parseDiffEntries(res.stdout, "") };
}

function parseCommitChunk(
  chunk: string,
  msgEndMarker: string,
): readonly ScanVirtualFile[] {
  const firstNl = chunk.indexOf("\n");
  if (firstNl === -1) return [];
  const shortSha = chunk.slice(0, firstNl).trim().slice(0, 8);
  const bodyAndDiff = chunk.slice(firstNl + 1);
  const msgEndIdx = bodyAndDiff.indexOf(msgEndMarker);
  if (msgEndIdx === -1) return [];

  const headerAndMsg = bodyAndDiff.slice(0, msgEndIdx).split("\n");
  const authorLine = headerAndMsg[0] ?? "";
  const committerLine = headerAndMsg[1] ?? "";
  const msgLines = headerAndMsg.slice(2);

  const metaLines: ScanSourceLine[] = [];
  if (authorLine.trim().length > 0) {
    metaLines.push({ location: `提交 ${shortSha}，作者`, text: authorLine });
  }
  if (committerLine.trim().length > 0) {
    metaLines.push({ location: `提交 ${shortSha}，提交者`, text: committerLine });
  }
  for (const [idx, msgLine] of msgLines.entries()) {
    if (msgLine.trim().length > 0) {
      metaLines.push({
        location: `提交 ${shortSha}，提交说明 第 ${String(idx + 1)} 行`,
        text: msgLine,
      });
    }
  }

  const out: ScanVirtualFile[] = [];
  if (metaLines.length > 0) {
    out.push({ locationPrefix: `提交 ${shortSha} 元信息`, lines: metaLines });
  }
  const diffText = bodyAndDiff.slice(msgEndIdx + msgEndMarker.length);
  out.push(...parseDiffEntries(diffText, `提交 ${shortSha}，`));
  return out;
}

export async function extractGitCommitFiles(
  params: GitExecContext & { readonly revArgs: readonly string[] },
): Promise<ExtractFilesOutcome> {
  const nonce = randomBytes(16).toString("hex");
  const commitMarker = `\x1eORCA_COMMIT_${nonce}:`;
  const msgEndMarker = `\x1eORCA_MSG_END_${nonce}`;

  const res = await runGitOrError(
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
    files.push(...parseCommitChunk(chunk, msgEndMarker));
  }
  return { ok: true, files };
}

function makeLineEntries(prefix: string, stdout: string): readonly ScanSourceLine[] {
  return stdout.split("\n").map((text, idx) => ({
    location: `${prefix} 第 ${String(idx + 1)} 行`,
    text,
  }));
}

async function peelAnnotatedTags(
  ctx: GitExecContext,
  localRef: string,
  initialSha: string,
  seenObjects: Set<string>,
  files: ScanVirtualFile[],
): Promise<
  | { readonly ok: true; readonly targetSha: string; readonly finalType: string }
  | { readonly ok: false; readonly message: string }
> {
  let targetSha = initialSha;
  let typeRes = await runGitOrError(ctx, ["cat-file", "-t", targetSha], "git cat-file -t");
  if (!typeRes.ok) return typeRes;

  while (typeRes.stdout.trim() === "tag") {
    if (!seenObjects.has(targetSha)) {
      seenObjects.add(targetSha);
      const tagRes = await runGitOrError(ctx, ["cat-file", "tag", targetSha], "git cat-file tag");
      if (!tagRes.ok) return tagRes;
      const prefix = `标签 ${localRef}（${targetSha.slice(0, 8)}）`;
      files.push({ locationPrefix: prefix, lines: makeLineEntries(prefix, tagRes.stdout) });
    }
    const peelRes = await runGitOrError(ctx, ["rev-parse", `${targetSha}^{}`], "git rev-parse");
    if (!peelRes.ok) return peelRes;
    const nextSha = peelRes.stdout.trim();
    if (nextSha === targetSha) break;
    targetSha = nextSha;
    typeRes = await runGitOrError(ctx, ["cat-file", "-t", targetSha], "git cat-file -t");
    if (!typeRes.ok) return typeRes;
  }
  return { ok: true, targetSha, finalType: typeRes.stdout.trim() };
}

async function extractTreeFiles(
  ctx: GitExecContext,
  localRef: string,
  treeSha: string,
  files: ScanVirtualFile[],
): Promise<string | null> {
  const lsRes = await runGitOrError(ctx, ["ls-tree", "-r", "-z", treeSha], "git ls-tree");
  if (!lsRes.ok) return lsRes.message;

  for (const entry of lsRes.stdout.split("\0")) {
    const tabIdx = entry.indexOf("\t");
    if (entry.length === 0 || tabIdx === -1) continue;
    const metaParts = entry.slice(0, tabIdx).split(/\s+/);
    const blobSha = metaParts[2];
    const relPath = entry.slice(tabIdx + 1);
    if (metaParts[1] !== "blob" || blobSha === undefined) continue;

    const blobRes = await runGitOrError(ctx, ["cat-file", "blob", blobSha], "git cat-file blob");
    if (!blobRes.ok) return blobRes.message;
    const prefix = `目录对象 ${localRef}，文件 ${relPath}`;
    files.push({ relPath, locationPrefix: prefix, lines: makeLineEntries(prefix, blobRes.stdout) });
  }
  return null;
}

async function extractUpdateCommitRange(params: {
  readonly ctx: GitExecContext;
  readonly update: PrePushUpdate;
  readonly targetSha: string;
  readonly remoteName: string;
  readonly isConfiguredRemote: boolean;
  readonly seenRanges: Set<string>;
  readonly files: ScanVirtualFile[];
}): Promise<string | null> {
  const { ctx, update, targetSha } = params;
  const hasRemoteCommit =
    !isZeroSha(update.remoteSha) &&
    (await captureCommand(ctx.gitBin, ["cat-file", "-e", `${update.remoteSha}^{commit}`], ctx.cwd, ctx.env))
      .exitCode === 0;
  const revArgs: readonly string[] = params.isConfiguredRemote
    ? hasRemoteCommit
      ? [targetSha, "--not", update.remoteSha, `--remotes=${params.remoteName}`]
      : [targetSha, "--not", `--remotes=${params.remoteName}`]
    : hasRemoteCommit
      ? [`${update.remoteSha}..${targetSha}`]
      : [targetSha];
  const key = revArgs.join("\0");
  if (params.seenRanges.has(key)) return null;
  params.seenRanges.add(key);

  const extracted = await extractGitCommitFiles({ ...ctx, revArgs });
  if (!extracted.ok) return extracted.message;
  params.files.push(...extracted.files);
  return null;
}

async function extractSinglePrePushUpdate(params: {
  readonly ctx: GitExecContext;
  readonly update: PrePushUpdate;
  readonly remoteName: string;
  readonly isConfiguredRemote: boolean;
  readonly seenRanges: Set<string>;
  readonly seenObjects: Set<string>;
  readonly files: ScanVirtualFile[];
}): Promise<string | null> {
  const { ctx, update, seenObjects, files } = params;
  if (isZeroSha(update.localSha)) return null;

  const peeled = await peelAnnotatedTags(ctx, update.localRef, update.localSha, seenObjects, files);
  if (!peeled.ok) return peeled.message;

  if (peeled.finalType === "blob") {
    if (seenObjects.has(peeled.targetSha)) return null;
    seenObjects.add(peeled.targetSha);
    const blobRes = await runGitOrError(ctx, ["cat-file", "blob", peeled.targetSha], "git cat-file blob");
    if (!blobRes.ok) return blobRes.message;
    const prefix = `文件对象 ${update.localRef}（${peeled.targetSha.slice(0, 8)}）`;
    files.push({ locationPrefix: prefix, lines: makeLineEntries(prefix, blobRes.stdout) });
    return null;
  }
  if (peeled.finalType === "tree") {
    if (seenObjects.has(peeled.targetSha)) return null;
    seenObjects.add(peeled.targetSha);
    return extractTreeFiles(ctx, update.localRef, peeled.targetSha, files);
  }
  if (peeled.finalType !== "commit") {
    return `无法识别的 git 对象类型：${peeled.finalType}`;
  }
  return extractUpdateCommitRange({
    ctx,
    update,
    targetSha: peeled.targetSha,
    remoteName: params.remoteName,
    isConfiguredRemote: params.isConfiguredRemote,
    seenRanges: params.seenRanges,
    files,
  });
}

export async function extractPrePushFiles(params: {
  readonly updates: readonly PrePushUpdate[];
  readonly remoteName?: string;
  readonly gitBin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<ExtractFilesOutcome> {
  const gitErr = await verifyGitBinary(params.gitBin, params.cwd, params.env);
  if (gitErr !== null) return { ok: false, message: gitErr };

  const remoteName = params.remoteName?.trim() ?? "";
  const isConfiguredRemote =
    remoteName.length > 0 &&
    (await captureCommand(params.gitBin, ["config", "--get", `remote.${remoteName}.url`], params.cwd, params.env))
      .exitCode === 0;

  const files: ScanVirtualFile[] = [];
  const seenRanges = new Set<string>();
  const seenObjects = new Set<string>();

  for (const update of params.updates) {
    const err = await extractSinglePrePushUpdate({
      ctx: params,
      update,
      remoteName,
      isConfiguredRemote,
      seenRanges,
      seenObjects,
      files,
    });
    if (err !== null) return { ok: false, message: err };
  }
  return { ok: true, files };
}
