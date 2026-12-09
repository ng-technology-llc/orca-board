import { decodeBytesToScanLines } from "../shared/binary-text.ts";
import {
  captureReadOnlyGitBuffer,
  captureReadOnlyGitText,
  formatGitFailure,
  verifyGitBinary,
} from "./git-command.ts";
import {
  extractGitCommitFiles,
  runGitTextOrError,
  type ExtractFilesOutcome,
  type GitExecContext,
} from "./git-extract.ts";
import { parseTagTargetSha } from "./git-range-tags.ts";
import {
  formatPathToken,
  formatRefToken,
  isZeroSha,
  type PrePushUpdate,
  type ScanSourceLine,
  type ScanVirtualFile,
} from "../shared/types.ts";

function makeLineEntries(prefix: string, stdout: string): readonly ScanSourceLine[] {
  return stdout.split("\n").map((text, idx) => ({
    location: `${prefix} line ${String(idx + 1)}`,
    text,
  }));
}

function appendPushRefNames(
  update: PrePushUpdate,
  updateIndex: number,
  seenRefs: Set<string>,
  files: ScanVirtualFile[],
): void {
  const lines: ScanSourceLine[] = [];
  for (const [label, refName] of [
    ["localRef", update.localRef],
    ["remoteRef", update.remoteRef],
  ] as const) {
    if (refName.length === 0 || seenRefs.has(refName)) continue;
    seenRefs.add(refName);
    lines.push({
      location: `push #${String(updateIndex)} ${label} (${formatRefToken(refName)}) name`,
      text: refName,
      isPath: true,
    });
  }
  if (lines.length > 0) {
    files.push({
      locationPrefix: `push #${String(updateIndex)} ref names`,
      safeLocationPrefix: `push #${String(updateIndex)} ref names`,
      lines,
    });
  }
}

async function peelAnnotatedTags(
  ctx: GitExecContext,
  refToken: string,
  initialSha: string,
  seenObjects: Set<string>,
  files: ScanVirtualFile[],
): Promise<
  | { readonly ok: true; readonly targetSha: string; readonly finalType: string }
  | { readonly ok: false; readonly message: string }
> {
  let targetSha = initialSha;
  let typeRes = await runGitTextOrError(ctx, ["cat-file", "-t", targetSha], "git cat-file -t");
  if (!typeRes.ok) return typeRes;

  while (typeRes.stdout.trim() === "tag") {
    const tagRes = await runGitTextOrError(ctx, ["cat-file", "tag", targetSha], "git cat-file tag");
    if (!tagRes.ok) return tagRes;
    if (!seenObjects.has(targetSha)) {
      seenObjects.add(targetSha);
      const shortSha = targetSha.slice(0, 8);
      const prefix = `tag (${shortSha}, ${refToken})`;
      files.push({
        locationPrefix: prefix,
        safeLocationPrefix: prefix,
        lines: makeLineEntries(prefix, tagRes.stdout),
      });
    }
    const nextSha = parseTagTargetSha(tagRes.stdout);
    if (nextSha === null || nextSha === targetSha) break;
    targetSha = nextSha;
    typeRes = await runGitTextOrError(ctx, ["cat-file", "-t", targetSha], "git cat-file -t");
    if (!typeRes.ok) return typeRes;
  }
  return { ok: true, targetSha, finalType: typeRes.stdout.trim() };
}

async function extractTreeFiles(
  ctx: GitExecContext,
  refToken: string,
  treeSha: string,
  files: ScanVirtualFile[],
): Promise<string | null> {
  const lsRes = await runGitTextOrError(ctx, ["ls-tree", "-r", "-z", treeSha], "git ls-tree");
  if (!lsRes.ok) return lsRes.message;

  const treeScope = `tree (${treeSha.slice(0, 8)}, ${refToken})`;
  let fileIndex = 0;
  for (const entry of lsRes.stdout.split("\0")) {
    const tabIdx = entry.indexOf("\t");
    if (entry.length === 0 || tabIdx === -1) continue;
    const metaParts = entry.slice(0, tabIdx).split(/\s+/);
    const blobSha = metaParts[2];
    const relPath = entry.slice(tabIdx + 1);
    if (metaParts[1] !== "blob" || blobSha === undefined) continue;

    fileIndex += 1;
    const blobRes = await captureReadOnlyGitBuffer(
      ctx.gitBin,
      ["cat-file", "blob", blobSha],
      ctx.cwd,
      ctx.env,
    );
    if (blobRes.exitCode !== 0) {
      return formatGitFailure("git cat-file blob", blobRes.exitCode, blobRes.stderr);
    }
    const safeScope = `${treeScope}, file #${String(fileIndex)}`;
    const prefix = `${safeScope} (${formatPathToken(relPath)})`;
    files.push({
      relPath,
      locationPrefix: prefix,
      safeLocationPrefix: safeScope,
      lines: decodeBytesToScanLines(blobRes.stdout, prefix),
    });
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
    (
      await captureReadOnlyGitText(
        ctx.gitBin,
        ["cat-file", "-e", `${update.remoteSha}^{commit}`],
        ctx.cwd,
        ctx.env,
      )
    ).exitCode === 0;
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
  readonly updateIndex: number;
  readonly remoteName: string;
  readonly isConfiguredRemote: boolean;
  readonly seenRanges: Set<string>;
  readonly seenObjects: Set<string>;
  readonly seenRefs: Set<string>;
  readonly files: ScanVirtualFile[];
}): Promise<string | null> {
  const { ctx, update, updateIndex, seenObjects, seenRefs, files } = params;
  if (isZeroSha(update.localSha)) return null;

  appendPushRefNames(update, updateIndex, seenRefs, files);
  const refToken = formatRefToken(update.localRef);
  const peeled = await peelAnnotatedTags(ctx, refToken, update.localSha, seenObjects, files);
  if (!peeled.ok) return peeled.message;

  if (peeled.finalType === "blob") {
    if (seenObjects.has(peeled.targetSha)) return null;
    seenObjects.add(peeled.targetSha);
    const blobRes = await captureReadOnlyGitBuffer(
      ctx.gitBin,
      ["cat-file", "blob", peeled.targetSha],
      ctx.cwd,
      ctx.env,
    );
    if (blobRes.exitCode !== 0) {
      return formatGitFailure("git cat-file blob", blobRes.exitCode, blobRes.stderr);
    }
    const prefix = `blob (${peeled.targetSha.slice(0, 8)}, ${refToken})`;
    files.push({
      locationPrefix: prefix,
      safeLocationPrefix: prefix,
      lines: decodeBytesToScanLines(blobRes.stdout, prefix),
    });
    return null;
  }
  if (peeled.finalType === "tree") {
    if (seenObjects.has(peeled.targetSha)) return null;
    seenObjects.add(peeled.targetSha);
    return extractTreeFiles(ctx, refToken, peeled.targetSha, files);
  }
  if (peeled.finalType !== "commit") {
    return `unrecognized git object type: ${peeled.finalType}`;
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
  readonly remoteUrl?: string;
  readonly gitBin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<ExtractFilesOutcome> {
  const gitErr = await verifyGitBinary(params.gitBin, params.cwd, params.env);
  if (gitErr !== null) return { ok: false, message: gitErr };

  const remoteName = params.remoteName?.trim() ?? "";
  const remoteUrl = params.remoteUrl?.trim();
  let isConfiguredRemote = false;
  if (remoteName.length > 0) {
    const cfgRes = await captureReadOnlyGitText(
      params.gitBin,
      ["config", "--get", `remote.${remoteName}.url`],
      params.cwd,
      params.env,
    );
    const configuredUrl = cfgRes.stdout.trim();
    isConfiguredRemote =
      cfgRes.exitCode === 0 &&
      configuredUrl.length > 0 &&
      (remoteUrl === undefined || remoteUrl.length === 0 || remoteUrl === configuredUrl);
  }

  const files: ScanVirtualFile[] = [];
  const seenRanges = new Set<string>();
  const seenObjects = new Set<string>();
  const seenRefs = new Set<string>();

  for (const [idx, update] of params.updates.entries()) {
    const err = await extractSinglePrePushUpdate({
      ctx: params,
      update,
      updateIndex: idx + 1,
      remoteName,
      isConfiguredRemote,
      seenRanges,
      seenObjects,
      seenRefs,
      files,
    });
    if (err !== null) return { ok: false, message: err };
  }
  return { ok: true, files };
}
