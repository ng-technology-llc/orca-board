import { parseDiffEntries, type DiffLocationFormatter } from "./diff-parser.ts";
import { runGitTextOrError, type GitExecContext } from "./git-extract.ts";
import {
  buildPrePushUpdateRevArgs,
  peelAnnotatedTagChain,
  preparePrePushContext,
} from "./git-pre-push-range.ts";
import { formatRefToken, isZeroSha, type PrePushUpdate } from "../shared/types.ts";

export interface PrePushAddedLine {
  readonly lineNumber: number;
  readonly text: string;
}

export interface PrePushAddedFile {
  readonly path: string;
  readonly addedLines: readonly PrePushAddedLine[];
}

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
    }
  | { readonly ok: false; readonly message: string };

const LINE_NUMBER_FORMATTER: DiffLocationFormatter = {
  filePrefix: (prefix, filePath) => `${prefix}${filePath}`,
  fileLine: (prefix, filePath, lineNumber) => `${prefix}${filePath}\0${String(lineNumber)}`,
};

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

function parseAddedFilesFromDiff(diffStdout: string): readonly PrePushAddedFile[] {
  const entries = parseDiffEntries(diffStdout, "", LINE_NUMBER_FORMATTER);
  const files: PrePushAddedFile[] = [];
  for (const entry of entries) {
    if (entry.relPath === undefined || entry.lines.length === 0) continue;
    const addedLines: PrePushAddedLine[] = [];
    for (const line of entry.lines) {
      const sepIdx = line.location.lastIndexOf("\0");
      const rawLineNo = sepIdx === -1 ? line.location : line.location.slice(sepIdx + 1);
      const parsed = Number.parseInt(rawLineNo, 10);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        addedLines.push({ lineNumber: parsed, text: line.text });
      }
    }
    if (addedLines.length > 0) {
      files.push({ path: entry.relPath, addedLines });
    }
  }
  return files;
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

  return {
    ok: true,
    commit: {
      sha,
      shortSha: sha.slice(0, 8),
      message: msgRes.stdout,
      files: parseAddedFilesFromDiff(diffRes.stdout),
    },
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

/**
 * Extracts only newly pushed commit messages, newly added diff lines (with
 * new-file line numbers), and annotated tag bodies for a git pre-push hook.
 * Pre-existing unchanged lines in modified files are excluded.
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
  const { remoteName, isConfiguredRemote } = prepared.context;

  const commits: PrePushAddedCommit[] = [];
  const tags: PrePushAddedTag[] = [];
  const seenRanges = new Set<string>();
  const seenCommits = new Set<string>();
  const seenTags = new Set<string>();

  for (const update of params.updates) {
    if (isZeroSha(update.localSha)) continue;
    const peeled = await peelUpdateTags({
      ctx: params,
      refToken: formatRefToken(update.localRef),
      initialSha: update.localSha,
      seenTags,
      tags,
    });
    if (!peeled.ok) return peeled;
    if (peeled.finalType !== "commit") continue;

    const revArgs = await buildPrePushUpdateRevArgs({
      ctx: params,
      update,
      targetSha: peeled.targetSha,
      remoteName,
      isConfiguredRemote,
    });
    const rangeKey = revArgs.join("\0");
    if (seenRanges.has(rangeKey)) continue;
    seenRanges.add(rangeKey);

    const err = await collectCommitsForRange({
      ctx: params,
      revArgs,
      seenCommits,
      commits,
    });
    if (err !== null) return { ok: false, message: err };
  }
  return { ok: true, commits, tags };
}
