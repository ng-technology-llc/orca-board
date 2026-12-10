import { runCommandBuffer } from "../../quality/check-shared.ts";

export interface CheckedOutCommitParents {
  readonly commitSha: string;
  readonly parents: readonly string[];
}

const UNBORN_OR_MISSING_HEAD_HINTS = [
  "ambiguous argument 'HEAD'",
  "bad revision 'HEAD'",
  "unknown revision",
  "Needed a single revision",
] as const;

/**
 * 解析 `git rev-list --parents -n 1 HEAD` 的单行输出（`<commit> [<parent1> <parent2> ...]`）。
 */
export function parseRevListParentsLine(raw: string): CheckedOutCommitParents | null {
  const tokens = raw
    .trim()
    .split(/\s+/u)
    .filter((token) => token.length > 0);
  const commitSha = tokens[0];
  if (commitSha === undefined) {
    return null;
  }
  return {
    commitSha,
    parents: tokens.slice(1),
  };
}

/**
 * 当工作区当前检出的是本 PR 头的双父试合并提交（如 GitHub `refs/pull/<n>/merge`：
 * 第一个父提交为合入时的目标主干，第二个父提交恰好是 PR 头）时，选取第一个父提交作为有效主干基准；
 * 其它情形一律沿用 PR 记下的基准引用。
 */
export function selectEffectiveBaseRef(params: {
  readonly recordedBaseRef: string;
  readonly prHeadSha: string;
  readonly checkedOut: CheckedOutCommitParents | null;
}): string {
  const { checkedOut } = params;
  if (
    checkedOut !== null &&
    checkedOut.commitSha !== params.prHeadSha &&
    checkedOut.parents.length === 2 &&
    checkedOut.parents[1] === params.prHeadSha
  ) {
    const firstParent = checkedOut.parents[0];
    if (firstParent !== undefined) {
      return firstParent;
    }
  }
  return params.recordedBaseRef;
}

async function resolveCommitSha(cwd: string, rev: string): Promise<string> {
  const out = await runCommandBuffer(
    "git",
    ["rev-parse", "--verify", `${rev}^{commit}`],
    cwd,
  );
  const sha = new TextDecoder("utf-8", { fatal: true }).decode(out).trim();
  if (sha.length < 7) {
    throw new Error(`无法解析提交引用：${rev}`);
  }
  return sha;
}

async function readCheckedOutCommitParents(
  cwd: string,
): Promise<CheckedOutCommitParents | null> {
  try {
    const out = await runCommandBuffer(
      "git",
      ["rev-list", "--parents", "-n", "1", "HEAD"],
      cwd,
    );
    return parseRevListParentsLine(
      new TextDecoder("utf-8", { fatal: true }).decode(out),
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (UNBORN_OR_MISSING_HEAD_HINTS.some((hint) => msg.includes(hint))) {
      return null;
    }
    throw err;
  }
}

/**
 * 解析 `evaluate-local` 与下游 `sync-base-config` 应使用的有效主干基准：
 * 工作区检出的是本 PR 头的试合并提交时，取其第一个父提交；否则返回 PR 记下的基准。
 */
export async function resolveEffectiveBaseRef(params: {
  readonly cwd: string;
  readonly recordedBaseRef: string;
  readonly prHeadRef: string;
}): Promise<string> {
  const [prHeadSha, checkedOut] = await Promise.all([
    resolveCommitSha(params.cwd, params.prHeadRef),
    readCheckedOutCommitParents(params.cwd),
  ]);
  return selectEffectiveBaseRef({
    recordedBaseRef: params.recordedBaseRef,
    prHeadSha,
    checkedOut,
  });
}
