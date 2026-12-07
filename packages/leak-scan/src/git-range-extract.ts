import {
  captureReadOnlyGitText,
  formatGitFailure,
  verifyGitBinary,
} from "./git-command.ts";
import {
  buildCommitMetaVirtualFile,
  extractSingleChangedEntry,
  parseRawDiffTreeZ,
  type ExtractedGitChangedFile,
  type ExtractedGitCommit,
  type ExtractedGitTag,
  type GitRangeCtx,
  type GitRangeExtractFailure,
  type GitRangeExtractOutcome,
  type GitRangeLimits,
  type GitTagInput,
  type RawDiffEntry,
} from "./git-range-helpers.ts";
import type { ScanVirtualFile } from "./types.ts";

export {
  parseRawDiffTreeZ,
  type ExtractedGitChangedFile,
  type ExtractedGitCommit,
  type ExtractedGitTag,
  type GitRangeExtractOutcome,
  type GitRangeLimits,
  type GitTagInput,
};

async function readCommitMetadata(
  ctx: GitRangeCtx,
  sha: string,
): Promise<
  | {
      readonly ok: true;
      readonly parents: readonly string[];
      readonly authorName: string;
      readonly authorEmail: string;
      readonly committerName: string;
      readonly committerEmail: string;
      readonly message: string;
    }
  | { readonly ok: false; readonly message: string }
> {
  const res = await captureReadOnlyGitText(
    ctx.gitBin,
    ["log", "-n", "1", "--format=%P%x00%an%x00%ae%x00%cn%x00%ce%x00%B", sha],
    ctx.cwd,
    ctx.env,
  );
  if (res.exitCode !== 0) {
    return { ok: false, message: formatGitFailure("git log -n 1", res.exitCode, res.stderr) };
  }
  const fields = res.stdout.split("\0");
  const parentsRaw = (fields[0] ?? "").trim();
  return {
    ok: true,
    parents: parentsRaw.length > 0 ? parentsRaw.split(/\s+/) : [],
    authorName: fields[1] ?? "",
    authorEmail: fields[2] ?? "",
    committerName: fields[3] ?? "",
    committerEmail: fields[4] ?? "",
    message: fields.slice(5).join("\0"),
  };
}

async function extractCommitChangedFiles(params: {
  readonly ctx: GitRangeCtx;
  readonly sha: string;
  readonly shortSha: string;
  readonly limits: GitRangeLimits;
  readonly totalBytesRef: { value: number };
  readonly virtualFiles: ScanVirtualFile[];
}): Promise<
  | { readonly ok: true; readonly changedFiles: readonly ExtractedGitChangedFile[] }
  | GitRangeExtractFailure
> {
  const diffTree = await captureReadOnlyGitText(
    params.ctx.gitBin,
    ["diff-tree", "-r", "--root", "--no-commit-id", "-m", "-M", "-z", params.sha],
    params.ctx.cwd,
    params.ctx.env,
  );
  if (diffTree.exitCode !== 0) {
    return {
      ok: false,
      code: "git_error",
      message: formatGitFailure("git diff-tree", diffTree.exitCode, diffTree.stderr),
    };
  }
  const deduped = new Map<string, RawDiffEntry>();
  for (const entry of parseRawDiffTreeZ(diffTree.stdout)) {
    const key = `${entry.status}\0${entry.oldPath ?? ""}\0${entry.path}\0${entry.newSha}`;
    if (!deduped.has(key)) deduped.set(key, entry);
  }
  const changedFiles: ExtractedGitChangedFile[] = [];
  for (const entry of deduped.values()) {
    const res = await extractSingleChangedEntry({
      ctx: params.ctx,
      shortSha: params.shortSha,
      entry,
      limits: params.limits,
      totalBytesRef: params.totalBytesRef,
      virtualFiles: params.virtualFiles,
    });
    if (!res.ok) return res;
    changedFiles.push(res.file);
  }
  return { ok: true, changedFiles };
}

async function extractRequestedTags(
  ctx: GitRangeCtx,
  tagInputs: readonly GitTagInput[],
  virtualFiles: ScanVirtualFile[],
): Promise<
  | { readonly ok: true; readonly tags: readonly ExtractedGitTag[] }
  | GitRangeExtractFailure
> {
  const tags: ExtractedGitTag[] = [];
  for (const input of tagInputs) {
    const typeRes = await captureReadOnlyGitText(
      ctx.gitBin,
      ["cat-file", "-t", input.sha],
      ctx.cwd,
      ctx.env,
    );
    if (typeRes.exitCode !== 0) {
      return {
        ok: false,
        code: "git_error",
        message: formatGitFailure("git cat-file -t", typeRes.exitCode, typeRes.stderr),
      };
    }
    if (typeRes.stdout.trim() !== "tag") continue;
    const tagRes = await captureReadOnlyGitText(
      ctx.gitBin,
      ["cat-file", "tag", input.sha],
      ctx.cwd,
      ctx.env,
    );
    if (tagRes.exitCode !== 0) {
      return {
        ok: false,
        code: "git_error",
        message: formatGitFailure("git cat-file tag", tagRes.exitCode, tagRes.stderr),
      };
    }
    tags.push({ refName: input.refName, sha: input.sha, content: tagRes.stdout });
    const shortSha = input.sha.slice(0, 8);
    virtualFiles.push({
      relPath: input.refName,
      locationPrefix: `tag ${shortSha}`,
      safeLocationPrefix: `tag ${shortSha}`,
      lines: tagRes.stdout.split("\n").map((text, idx) => ({
        location: `tag ${shortSha} line ${String(idx + 1)}`,
        text,
      })),
    });
  }
  return { ok: true, tags };
}

async function listCommitShas(
  ctx: GitRangeCtx,
  revArgs: readonly string[],
  maxCommits: number | undefined,
): Promise<
  | { readonly ok: true; readonly shas: readonly string[] }
  | GitRangeExtractFailure
> {
  const revList = await captureReadOnlyGitText(
    ctx.gitBin,
    ["rev-list", "--reverse", ...revArgs],
    ctx.cwd,
    ctx.env,
  );
  if (revList.exitCode !== 0) {
    return {
      ok: false,
      code: "git_error",
      message: formatGitFailure("git rev-list", revList.exitCode, revList.stderr),
    };
  }
  const shas = revList.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (maxCommits !== undefined && shas.length > maxCommits) {
    return {
      ok: false,
      code: "limit_exceeded",
      limitKind: "max_commits",
      message: `commit count exceeds maxCommits (${String(shas.length)} > ${String(maxCommits)})`,
    };
  }
  return { ok: true, shas };
}

/**
 * Extracts all outbound content for a git revision range (commits, authors, messages,
 * changed/renamed file paths, full contents of added/modified files with binary/UTF-16 decoding,
 * and optional annotated tags) with optional commit and byte-size limits.
 */
export async function extractGitRangeContent(params: {
  readonly gitBin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly revArgs: readonly string[];
  readonly tags?: readonly GitTagInput[];
  readonly limits?: GitRangeLimits;
}): Promise<GitRangeExtractOutcome> {
  const gitErr = await verifyGitBinary(params.gitBin, params.cwd, params.env);
  if (gitErr !== null) return { ok: false, code: "invalid_git", message: gitErr };

  const limits = params.limits ?? {};
  const listRes = await listCommitShas(params, params.revArgs, limits.maxCommits);
  if (!listRes.ok) return listRes;

  const commits: ExtractedGitCommit[] = [];
  const virtualFiles: ScanVirtualFile[] = [];
  const totalBytesRef = { value: 0 };

  for (const sha of listRes.shas) {
    const shortSha = sha.slice(0, 8);
    const meta = await readCommitMetadata(params, sha);
    if (!meta.ok) return { ok: false, code: "git_error", message: meta.message };

    const filesRes = await extractCommitChangedFiles({
      ctx: params,
      sha,
      shortSha,
      limits,
      totalBytesRef,
      virtualFiles,
    });
    if (!filesRes.ok) return filesRes;

    const commit: ExtractedGitCommit = {
      sha,
      shortSha,
      parents: meta.parents,
      authorName: meta.authorName,
      authorEmail: meta.authorEmail,
      committerName: meta.committerName,
      committerEmail: meta.committerEmail,
      message: meta.message,
      changedFiles: filesRes.changedFiles,
    };
    commits.push(commit);
    const metaVf = buildCommitMetaVirtualFile(commit);
    if (metaVf !== null) virtualFiles.push(metaVf);
  }

  const tagsRes = await extractRequestedTags(params, params.tags ?? [], virtualFiles);
  if (!tagsRes.ok) return tagsRes;

  return {
    ok: true,
    commits,
    tags: tagsRes.tags,
    virtualFiles,
    totalFileBytes: totalBytesRef.value,
  };
}
