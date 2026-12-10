import { captureReadOnlyGitText, verifyGitBinary } from "./git-command.ts";
import { runGitTextOrError, type GitExecContext } from "./git-extract.ts";
import { parseTagTargetSha } from "./git-range-tags.ts";
import { isZeroSha, type PrePushUpdate } from "../shared/types.ts";

export interface PreparedPrePushContext {
  readonly remoteName: string;
  readonly isConfiguredRemote: boolean;
}

/**
 * Verifies the git binary and resolves whether `remoteName` matches a
 * configured remote in the current repository.
 */
export async function preparePrePushContext(params: {
  readonly ctx: GitExecContext;
  readonly remoteName?: string;
  readonly remoteUrl?: string;
}): Promise<
  | { readonly ok: true; readonly context: PreparedPrePushContext }
  | { readonly ok: false; readonly message: string }
> {
  const gitErr = await verifyGitBinary(params.ctx.gitBin, params.ctx.cwd, params.ctx.env);
  if (gitErr !== null) return { ok: false, message: gitErr };

  const remoteName = params.remoteName?.trim() ?? "";
  const remoteUrl = params.remoteUrl?.trim();
  let isConfiguredRemote = false;
  if (remoteName.length > 0) {
    const cfgRes = await captureReadOnlyGitText(
      params.ctx.gitBin,
      ["config", "--get", `remote.${remoteName}.url`],
      params.ctx.cwd,
      params.ctx.env,
    );
    const configuredUrl = cfgRes.stdout.trim();
    isConfiguredRemote =
      cfgRes.exitCode === 0 &&
      configuredUrl.length > 0 &&
      (remoteUrl === undefined || remoteUrl.length === 0 || remoteUrl === configuredUrl);
  }
  return { ok: true, context: { remoteName, isConfiguredRemote } };
}

/**
 * Peels nested annotated git tags starting at `initialSha`, invoking `onTag`
 * once per unique tag object and returning the final peeled object SHA and type.
 */
export async function peelAnnotatedTagChain(params: {
  readonly ctx: GitExecContext;
  readonly initialSha: string;
  readonly seenTagShas: Set<string>;
  readonly onTag: (tagSha: string, rawTag: string) => void;
}): Promise<
  | { readonly ok: true; readonly targetSha: string; readonly finalType: string }
  | { readonly ok: false; readonly message: string }
> {
  const { ctx, seenTagShas, onTag } = params;
  let targetSha = params.initialSha;
  let typeRes = await runGitTextOrError(ctx, ["cat-file", "-t", targetSha], "git cat-file -t");
  if (!typeRes.ok) return typeRes;

  while (typeRes.stdout.trim() === "tag") {
    const tagRes = await runGitTextOrError(ctx, ["cat-file", "tag", targetSha], "git cat-file tag");
    if (!tagRes.ok) return tagRes;
    if (!seenTagShas.has(targetSha)) {
      seenTagShas.add(targetSha);
      onTag(targetSha, tagRes.stdout);
    }
    const nextSha = parseTagTargetSha(tagRes.stdout);
    if (nextSha === null || nextSha === targetSha) break;
    targetSha = nextSha;
    typeRes = await runGitTextOrError(ctx, ["cat-file", "-t", targetSha], "git cat-file -t");
    if (!typeRes.ok) return typeRes;
  }
  return { ok: true, targetSha, finalType: typeRes.stdout.trim() };
}

/**
 * Computes the `git rev-list` revision arguments covering commits newly
 * introduced by a single pre-push ref update.
 */
export async function buildPrePushUpdateRevArgs(params: {
  readonly ctx: GitExecContext;
  readonly update: PrePushUpdate;
  readonly targetSha: string;
  readonly remoteName: string;
  readonly isConfiguredRemote: boolean;
}): Promise<readonly string[]> {
  const { ctx, update, targetSha, remoteName, isConfiguredRemote } = params;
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
  if (isConfiguredRemote) {
    return hasRemoteCommit
      ? [targetSha, "--not", update.remoteSha, `--remotes=${remoteName}`]
      : [targetSha, "--not", `--remotes=${remoteName}`];
  }
  return hasRemoteCommit ? [`${update.remoteSha}..${targetSha}`] : [targetSha];
}

export interface TreeBlobEntry {
  readonly blobSha: string;
  readonly relPath: string;
}

/**
 * Lists all blob entries under a git tree object via `git ls-tree -r -z`.
 */
export async function listTreeBlobs(
  ctx: GitExecContext,
  treeSha: string,
): Promise<{ readonly ok: true; readonly entries: readonly TreeBlobEntry[] } | { readonly ok: false; readonly message: string }> {
  const lsRes = await runGitTextOrError(ctx, ["ls-tree", "-r", "-z", treeSha], "git ls-tree");
  if (!lsRes.ok) return lsRes;
  const entries: TreeBlobEntry[] = [];
  for (const entry of lsRes.stdout.split("\0")) {
    const tabIdx = entry.indexOf("\t");
    if (entry.length === 0 || tabIdx === -1) continue;
    const metaParts = entry.slice(0, tabIdx).split(/\s+/u);
    const blobSha = metaParts[2];
    const relPath = entry.slice(tabIdx + 1);
    if (metaParts[1] !== "blob" || blobSha === undefined) continue;
    entries.push({ blobSha, relPath });
  }
  return { ok: true, entries };
}
