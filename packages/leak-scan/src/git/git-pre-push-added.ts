import { runGitTextOrError, type GitExecContext } from "./git-extract.ts";
import {
  appendBinaryFallbackFiles,
  collectFilesWithTextHunks,
  extractBareBlobObject,
  extractTreeBlobObjects,
  parseAddedFilesFromDiff,
  type PrePushAddedBlob,
  type PrePushAddedFile,
  type PrePushAddedLine,
} from "./git-pre-push-added-blobs.ts";
import {
  buildPrePushUpdateRevArgs,
  peelAnnotatedTagChain,
  preparePrePushContext,
} from "./git-pre-push-range.ts";
import { formatRefToken, isZeroSha, type PrePushUpdate } from "../shared/types.ts";

export type { PrePushAddedBlob, PrePushAddedFile, PrePushAddedLine };

export interface PrePushAddedCommit {
  readonly sha: string;
  readonly shortSha: string;
  readonly message: string;
  readonly files: readonly PrePushAddedFile[];
}

export interface PrePushAddedTag {
  readonly sha: string;
  readonly shortSha: string;
  readonly refToken: string;
  readonly message: string;
}

export type ExtractPrePushAddedOutcome =
  | {
      readonly ok: true;
      readonly commits: readonly PrePushAddedCommit[];
      readonly tags: readonly PrePushAddedTag[];
      readonly blobs: readonly PrePushAddedBlob[];
    }
  | { readonly ok: false; readonly message: string };

function extractAnnotatedTagBody(rawTag: string): string {
  const sepIdx = rawTag.indexOf("\n\n");
  return sepIdx === -1 ? "" : rawTag.slice(sepIdx + 2);
}

function peelUpdateTags(params: {
  readonly ctx: GitExecContext;
  readonly refToken: string;
  readonly initialSha: string;
  readonly seenTags: Set<string>;
  readonly tags: PrePushAddedTag[];
}): Promise<
  | { readonly ok: true; readonly targetSha: string; readonly finalType: string }
  | { readonly ok: false; readonly message: string }
> {
  return peelAnnotatedTagChain({
    ctx: params.ctx,
    initialSha: params.initialSha,
    seenTagShas: params.seenTags,
    onTag: (tagSha, rawTag) => {
      const message = extractAnnotatedTagBody(rawTag);
      if (message.trim().length > 0) {
        params.tags.push({
          sha: tagSha,
          shortSha: tagSha.slice(0, 8),
          refToken: params.refToken,
          message,
        });
      }
    },
  });
}

async function extractCommitAddedContent(
  ctx: GitExecContext,
  sha: string,
): Promise<{ readonly ok: true; readonly commit: PrePushAddedCommit } | { readonly ok: false; readonly message: string }> {
  const msgRes = await runGitTextOrError(ctx, ["log", "-n", "1", "--format=%B", sha], "git log -n 1");
  if (!msgRes.ok) return msgRes;

  const diffRes = await runGitTextOrError(
    ctx,
    [
      "-c",
      "core.quotepath=false",
      "-c",
      "diff.noprefix=false",
      "diff-tree",
      "-r",
      "--root",
      "-p",
      "--cc",
      "--no-commit-id",
      "-U0",
      "--no-color",
      "--no-renames",
      sha,
    ],
    "git diff-tree",
  );
  if (!diffRes.ok) return diffRes;

  const files: PrePushAddedFile[] = [...parseAddedFilesFromDiff(diffRes.stdout)];
  const binaryErr = await appendBinaryFallbackFiles({
    ctx,
    sha,
    filesWithTextHunk: collectFilesWithTextHunks(diffRes.stdout),
    files,
  });
  if (binaryErr !== null) return { ok: false, message: binaryErr };

  return {
    ok: true,
    commit: { sha, shortSha: sha.slice(0, 8), message: msgRes.stdout, files },
  };
}

async function collectCommitsForRange(params: {
  readonly ctx: GitExecContext;
  readonly revArgs: readonly string[];
  readonly seenCommits: Set<string>;
  readonly commits: PrePushAddedCommit[];
}): Promise<string | null> {
  const { ctx, revArgs, seenCommits, commits } = params;
  const revList = await runGitTextOrError(ctx, ["rev-list", "--reverse", ...revArgs], "git rev-list");
  if (!revList.ok) return revList.message;

  const shas = revList.stdout
    .split(/\r?\n/u)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const sha of shas) {
    if (seenCommits.has(sha)) continue;
    seenCommits.add(sha);
    const extracted = await extractCommitAddedContent(ctx, sha);
    if (!extracted.ok) return extracted.message;
    commits.push(extracted.commit);
  }
  return null;
}

async function processSingleAddedUpdate(params: {
  readonly ctx: GitExecContext;
  readonly update: PrePushUpdate;
  readonly remoteName: string;
  readonly isConfiguredRemote: boolean;
  readonly seenRanges: Set<string>;
  readonly seenCommits: Set<string>;
  readonly seenTags: Set<string>;
  readonly seenObjects: Set<string>;
  readonly commits: PrePushAddedCommit[];
  readonly tags: PrePushAddedTag[];
  readonly blobs: PrePushAddedBlob[];
}): Promise<string | null> {
  const { ctx, update } = params;
  if (isZeroSha(update.localSha)) return null;
  const refToken = formatRefToken(update.localRef);
  const peeled = await peelUpdateTags({
    ctx,
    refToken,
    initialSha: update.localSha,
    seenTags: params.seenTags,
    tags: params.tags,
  });
  if (!peeled.ok) return peeled.message;

  if (peeled.finalType === "blob") {
    if (params.seenObjects.has(peeled.targetSha)) return null;
    params.seenObjects.add(peeled.targetSha);
    return extractBareBlobObject({ ctx, blobSha: peeled.targetSha, refToken, blobs: params.blobs });
  }
  if (peeled.finalType === "tree") {
    if (params.seenObjects.has(peeled.targetSha)) return null;
    params.seenObjects.add(peeled.targetSha);
    return extractTreeBlobObjects({ ctx, treeSha: peeled.targetSha, refToken, blobs: params.blobs });
  }
  if (peeled.finalType !== "commit") {
    return `unrecognized git object type: ${peeled.finalType}`;
  }
  const revArgs = await buildPrePushUpdateRevArgs({
    ctx,
    update,
    targetSha: peeled.targetSha,
    remoteName: params.remoteName,
    isConfiguredRemote: params.isConfiguredRemote,
  });
  const rangeKey = revArgs.join("\0");
  if (params.seenRanges.has(rangeKey)) return null;
  params.seenRanges.add(rangeKey);
  return collectCommitsForRange({ ctx, revArgs, seenCommits: params.seenCommits, commits: params.commits });
}

/**
 * Extracts newly pushed commit messages, newly added diff lines (with
 * multi-encoding fallback for `-diff`/NUL/UTF-16 blobs), annotated tag bodies,
 * and pushed blob/tree targets for a git pre-push hook.
 */
export async function extractPrePushAddedTexts(params: {
  readonly updates: readonly PrePushUpdate[];
  readonly remoteName?: string;
  readonly remoteUrl?: string;
  readonly gitBin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<ExtractPrePushAddedOutcome> {
  const prepared = await preparePrePushContext({
    ctx: params,
    ...(params.remoteName !== undefined ? { remoteName: params.remoteName } : {}),
    ...(params.remoteUrl !== undefined ? { remoteUrl: params.remoteUrl } : {}),
  });
  if (!prepared.ok) return prepared;

  const commits: PrePushAddedCommit[] = [];
  const tags: PrePushAddedTag[] = [];
  const blobs: PrePushAddedBlob[] = [];
  const seenRanges = new Set<string>();
  const seenCommits = new Set<string>();
  const seenTags = new Set<string>();
  const seenObjects = new Set<string>();

  for (const update of params.updates) {
    const err = await processSingleAddedUpdate({
      ctx: params,
      update,
      remoteName: prepared.context.remoteName,
      isConfiguredRemote: prepared.context.isConfiguredRemote,
      seenRanges,
      seenCommits,
      seenTags,
      seenObjects,
      commits,
      tags,
      blobs,
    });
    if (err !== null) return { ok: false, message: err };
  }
  return { ok: true, commits, tags, blobs };
}
