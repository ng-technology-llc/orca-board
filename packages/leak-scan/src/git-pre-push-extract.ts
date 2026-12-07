import { decodeBytesToScanLines } from "./binary-text.ts";
import type { DiffLocationFormatter } from "./diff-parser.ts";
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
import {
  isZeroSha,
  type PrePushUpdate,
  type ScanSourceLine,
  type ScanVirtualFile,
} from "./types.ts";

function makeLineEntries(prefix: string, stdout: string): readonly ScanSourceLine[] {
  return stdout.split("\n").map((text, idx) => ({
    location: `${prefix} line ${String(idx + 1)}`,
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
  let typeRes = await runGitTextOrError(ctx, ["cat-file", "-t", targetSha], "git cat-file -t");
  if (!typeRes.ok) return typeRes;

  while (typeRes.stdout.trim() === "tag") {
    if (!seenObjects.has(targetSha)) {
      seenObjects.add(targetSha);
      const tagRes = await runGitTextOrError(ctx, ["cat-file", "tag", targetSha], "git cat-file tag");
      if (!tagRes.ok) return tagRes;
      const shortSha = targetSha.slice(0, 8);
      const prefix = `tag ${localRef} (${shortSha})`;
      files.push({
        relPath: localRef,
        locationPrefix: prefix,
        safeLocationPrefix: `tag ${shortSha}`,
        lines: makeLineEntries(prefix, tagRes.stdout),
      });
    }
    const peelRes = await runGitTextOrError(ctx, ["rev-parse", `${targetSha}^{}`], "git rev-parse");
    if (!peelRes.ok) return peelRes;
    const nextSha = peelRes.stdout.trim();
    if (nextSha === targetSha) break;
    targetSha = nextSha;
    typeRes = await runGitTextOrError(ctx, ["cat-file", "-t", targetSha], "git cat-file -t");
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
  const lsRes = await runGitTextOrError(ctx, ["ls-tree", "-r", "-z", treeSha], "git ls-tree");
  if (!lsRes.ok) return lsRes.message;

  for (const entry of lsRes.stdout.split("\0")) {
    const tabIdx = entry.indexOf("\t");
    if (entry.length === 0 || tabIdx === -1) continue;
    const metaParts = entry.slice(0, tabIdx).split(/\s+/);
    const blobSha = metaParts[2];
    const relPath = entry.slice(tabIdx + 1);
    if (metaParts[1] !== "blob" || blobSha === undefined) continue;

    const blobRes = await captureReadOnlyGitBuffer(
      ctx.gitBin,
      ["cat-file", "blob", blobSha],
      ctx.cwd,
      ctx.env,
    );
    if (blobRes.exitCode !== 0) {
      return formatGitFailure("git cat-file blob", blobRes.exitCode, blobRes.stderr);
    }
    const prefix = `tree ${localRef}, file ${relPath}`;
    files.push({
      relPath,
      locationPrefix: prefix,
      safeLocationPrefix: `tree ${treeSha.slice(0, 8)}`,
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
  readonly diffFormatter?: DiffLocationFormatter;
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

  const extracted = await extractGitCommitFiles({
    ...ctx,
    revArgs,
    ...(params.diffFormatter !== undefined ? { diffFormatter: params.diffFormatter } : {}),
  });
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
  readonly diffFormatter?: DiffLocationFormatter;
}): Promise<string | null> {
  const { ctx, update, seenObjects, files } = params;
  if (isZeroSha(update.localSha)) return null;

  const peeled = await peelAnnotatedTags(ctx, update.localRef, update.localSha, seenObjects, files);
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
    const shortSha = peeled.targetSha.slice(0, 8);
    const prefix = `blob ${update.localRef} (${shortSha})`;
    files.push({
      locationPrefix: prefix,
      safeLocationPrefix: `blob ${shortSha}`,
      lines: decodeBytesToScanLines(blobRes.stdout, prefix),
    });
    return null;
  }
  if (peeled.finalType === "tree") {
    if (seenObjects.has(peeled.targetSha)) return null;
    seenObjects.add(peeled.targetSha);
    return extractTreeFiles(ctx, update.localRef, peeled.targetSha, files);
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
    ...(params.diffFormatter !== undefined ? { diffFormatter: params.diffFormatter } : {}),
  });
}

export async function extractPrePushFiles(params: {
  readonly updates: readonly PrePushUpdate[];
  readonly remoteName?: string;
  readonly gitBin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly diffFormatter?: DiffLocationFormatter;
}): Promise<ExtractFilesOutcome> {
  const gitErr = await verifyGitBinary(params.gitBin, params.cwd, params.env);
  if (gitErr !== null) return { ok: false, message: gitErr };

  const remoteName = params.remoteName?.trim() ?? "";
  const isConfiguredRemote =
    remoteName.length > 0 &&
    (
      await captureReadOnlyGitText(
        params.gitBin,
        ["config", "--get", `remote.${remoteName}.url`],
        params.cwd,
        params.env,
      )
    ).exitCode === 0;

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
      ...(params.diffFormatter !== undefined ? { diffFormatter: params.diffFormatter } : {}),
    });
    if (err !== null) return { ok: false, message: err };
  }
  return { ok: true, files };
}
