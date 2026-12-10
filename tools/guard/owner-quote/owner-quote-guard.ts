import {
  DEFAULT_OWNER_QUOTE_DAYS,
  extractPrePushAddedTexts,
  isZeroSha,
  openOwnerQuoteCacheSession,
  resolveDefaultOwnerQuoteCacheDir,
  resolveDefaultOwnerQuoteExcludeFile,
  resolveDefaultOwnerQuoteRoots,
  type OwnerQuoteCheckResult,
  type PrePushAddedBlob,
  type PrePushAddedCommit,
  type PrePushUpdate,
} from "@orca-board/leak-scan";
import {
  OWNER_QUOTE_PASS_ENV,
  buildGhOutboundPassScope,
  buildGitPushPassScope,
  formatOwnerQuoteGuardFailure,
  formatSafeOwnerQuoteError,
  issueOwnerQuotePass,
  verifyOwnerQuotePass,
  type OutboundPassTextPart,
  type OwnerQuoteGuardOutcome,
} from "./owner-quote-pass.ts";

export {
  OWNER_QUOTE_PASS_ENV,
  formatOwnerQuoteGuardFailure,
  formatSafeOwnerQuoteError,
  type OwnerQuoteGuardOutcome,
};

export interface NumberedLine {
  readonly lineNumber: number;
  readonly text: string;
}

export interface LineRange {
  readonly startLine: number;
  readonly endLine: number;
}

/**
 * 当调用方在测试里通过 `homeDir` 指定了临时家目录、而 `env.HOME` 未设时补齐 `HOME`，
 * 避免原话库回退读取宿主真实账号目录。
 */
function resolveOwnerQuoteEnv(
  env: Readonly<Record<string, string | undefined>>,
  homeDir?: string,
): Readonly<Record<string, string | undefined>> {
  const currentHome = env["HOME"]?.trim();
  if (homeDir !== undefined && homeDir.length > 0 && (currentHome === undefined || currentHome.length === 0)) {
    return { ...env, HOME: homeDir };
  }
  return env;
}

function splitContiguousGroups(lines: readonly NumberedLine[]): readonly (readonly NumberedLine[])[] {
  const groups: NumberedLine[][] = [];
  for (const line of lines) {
    const lastGroup = groups[groups.length - 1];
    const lastLine = lastGroup?.[lastGroup.length - 1];
    if (lastGroup !== undefined && lastLine !== undefined && line.lineNumber === lastLine.lineNumber + 1) {
      lastGroup.push(line);
    } else {
      groups.push([line]);
    }
  }
  return groups;
}

/**
 * 对带行号的新增行列表做原话定位：先整段查一次（干净文件 O(1) 跳过），
 * 命中后优先定位到精确单行，跨行折行时再退回到命中的连续行区间。
 */
export function findMatchedLineRanges(
  lines: readonly NumberedLine[],
  checkText: (text: string) => OwnerQuoteCheckResult,
): readonly LineRange[] {
  if (lines.length === 0) return [];
  const wholeText = lines.map((l) => l.text).join("\n");
  if (!checkText(wholeText).matched) return [];

  const singleLineHits: LineRange[] = [];
  for (const line of lines) {
    if (checkText(line.text).matched) {
      singleLineHits.push({ startLine: line.lineNumber, endLine: line.lineNumber });
    }
  }
  if (singleLineHits.length > 0) return singleLineHits;

  const groupHits: LineRange[] = [];
  for (const group of splitContiguousGroups(lines)) {
    const first = group[0];
    const last = group[group.length - 1];
    if (first === undefined || last === undefined) continue;
    if (checkText(group.map((l) => l.text).join("\n")).matched) {
      groupHits.push({ startLine: first.lineNumber, endLine: last.lineNumber });
    }
  }
  if (groupHits.length > 0) return groupHits;

  const first = lines[0];
  const last = lines[lines.length - 1];
  return first !== undefined && last !== undefined
    ? [{ startLine: first.lineNumber, endLine: last.lineNumber }]
    : [];
}

function formatLineRangeLabel(range: LineRange): string {
  return range.startLine === range.endLine
    ? `第 ${String(range.startLine)} 行`
    : `第 ${String(range.startLine)}-${String(range.endLine)} 行`;
}

function collectCommitQuoteFindings(
  commit: PrePushAddedCommit,
  checkText: (text: string) => OwnerQuoteCheckResult,
  findings: string[],
): void {
  if (commit.message.trim().length > 0 && checkText(commit.message).matched) {
    findings.push(`- 提交 ${commit.shortSha} 的提交说明`);
  }
  for (const file of commit.files) {
    const ranges = findMatchedLineRanges(file.addedLines, checkText);
    for (const range of ranges) {
      findings.push(`- 提交 ${commit.shortSha}，文件 ${file.path} ${formatLineRangeLabel(range)}`);
    }
  }
}

function collectBlobQuoteFindings(
  blobs: readonly PrePushAddedBlob[],
  checkText: (text: string) => OwnerQuoteCheckResult,
  findings: string[],
): void {
  for (const blob of blobs) {
    const ranges = findMatchedLineRanges(blob.lines, checkText);
    for (const range of ranges) {
      const target =
        blob.path !== undefined
          ? `对象 ${blob.shortSha}（${blob.refToken}），文件 ${blob.path}`
          : `对象 ${blob.shortSha}（${blob.refToken}）`;
      findings.push(`- ${target} ${formatLineRangeLabel(range)}`);
    }
  }
}

function openDefaultOwnerQuoteSession(
  roots: readonly string[],
  cacheDir: string,
  excludeFile: string,
) {
  return openOwnerQuoteCacheSession({ roots, cacheDir, excludeFile, days: DEFAULT_OWNER_QUOTE_DAYS });
}

function scanGitAddedTextsInSession(params: {
  readonly roots: readonly string[];
  readonly cacheDir: string;
  readonly excludeFile: string;
  readonly commits: readonly PrePushAddedCommit[];
  readonly tags: readonly { readonly shortSha: string; readonly refToken: string; readonly message: string }[];
  readonly blobs: readonly PrePushAddedBlob[];
}): readonly string[] {
  const findings: string[] = [];
  const session = openDefaultOwnerQuoteSession(params.roots, params.cacheDir, params.excludeFile);
  try {
    for (const commit of params.commits) {
      collectCommitQuoteFindings(commit, session.checkText, findings);
    }
    for (const tag of params.tags) {
      if (session.checkText(tag.message).matched) {
        findings.push(`- 附注标签 ${tag.shortSha}（${tag.refToken}）的说明`);
      }
    }
    collectBlobQuoteFindings(params.blobs, session.checkText, findings);
    return findings;
  } finally {
    session.close();
  }
}

function finalizeFindingsOutcome(params: {
  readonly findings: readonly string[];
  readonly cacheDir: string;
  readonly scope: string;
  readonly invalidPassProvided: boolean;
}): OwnerQuoteGuardOutcome {
  if (params.findings.length === 0) return { kind: "clean" };
  return {
    kind: "matched",
    findings: params.findings,
    passCode: issueOwnerQuotePass({ cacheDir: params.cacheDir, scope: params.scope }),
    invalidPassProvided: params.invalidPassProvided,
  };
}

/**
 * 在 git pre-push 阶段检查本次推送新带出去的提交说明、新增改动行和附注标签是否含交办人原话。
 */
export async function checkGitPushOwnerQuotes(params: {
  readonly updates: readonly PrePushUpdate[];
  readonly remoteName: string;
  readonly remoteUrl: string;
  readonly gitBin: string;
  readonly cwd: string;
  readonly gitEnv: Readonly<Record<string, string | undefined>>;
  readonly guardEnv: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
}): Promise<OwnerQuoteGuardOutcome> {
  const effectiveEnv = resolveOwnerQuoteEnv(params.guardEnv, params.homeDir);
  const cacheDir = resolveDefaultOwnerQuoteCacheDir(effectiveEnv);
  const scope = buildGitPushPassScope({
    remoteName: params.remoteName,
    remoteUrl: params.remoteUrl,
    updates: params.updates,
  });

  try {
    const passStatus = verifyOwnerQuotePass({ env: effectiveEnv, cacheDir, scope });
    if (passStatus === "valid") return { kind: "bypassed" };
    if (!params.updates.some((u) => !isZeroSha(u.localSha))) return { kind: "clean" };

    const added = await extractPrePushAddedTexts({
      updates: params.updates,
      remoteName: params.remoteName,
      remoteUrl: params.remoteUrl,
      gitBin: params.gitBin,
      cwd: params.cwd,
      env: params.gitEnv,
    });
    if (!added.ok) {
      return { kind: "error", message: `提取新增内容失败（${added.message}），不能查就不推。` };
    }
    if (added.commits.length === 0 && added.tags.length === 0 && added.blobs.length === 0) {
      return { kind: "clean" };
    }

    const findings = scanGitAddedTextsInSession({
      roots: resolveDefaultOwnerQuoteRoots(effectiveEnv),
      cacheDir,
      excludeFile: resolveDefaultOwnerQuoteExcludeFile(effectiveEnv),
      commits: added.commits,
      tags: added.tags,
      blobs: added.blobs,
    });
    return finalizeFindingsOutcome({
      findings,
      cacheDir,
      scope,
      invalidPassProvided: passStatus === "invalid",
    });
  } catch (err: unknown) {
    return { kind: "error", message: formatSafeOwnerQuoteError(err, "推") };
  }
}

function splitTextToNumberedLines(text: string): readonly NumberedLine[] {
  const rawLines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  return rawLines.map((lineText, idx) => ({ lineNumber: idx + 1, text: lineText }));
}

function scanGhPartsInSession(params: {
  readonly roots: readonly string[];
  readonly cacheDir: string;
  readonly excludeFile: string;
  readonly parts: readonly OutboundPassTextPart[];
}): readonly string[] {
  const findings: string[] = [];
  const session = openDefaultOwnerQuoteSession(params.roots, params.cacheDir, params.excludeFile);
  try {
    for (const part of params.parts) {
      const ranges = findMatchedLineRanges(splitTextToNumberedLines(part.text), session.checkText);
      for (const range of ranges) {
        findings.push(`- ${part.label} ${formatLineRangeLabel(range)}`);
      }
    }
    if (findings.length === 0 && params.parts.length > 1) {
      const combined = params.parts.map((p) => p.text).join("\n");
      if (session.checkText(combined).matched) {
        findings.push("- 合并后的外发内容");
      }
    }
    return findings;
  } finally {
    session.close();
  }
}

/**
 * 在 gh 替身外发前检查本次命令要发出去的全部文字是否含交办人原话。
 */
export function checkGhOutboundOwnerQuotes(params: {
  readonly args: readonly string[];
  readonly parts: readonly OutboundPassTextPart[];
  readonly boundRepo?: string;
  readonly targetRepo?: string;
  readonly localGitTarget?: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
}): OwnerQuoteGuardOutcome {
  const nonEmptyParts = params.parts.filter((p) => p.text.trim().length > 0);
  if (nonEmptyParts.length === 0) return { kind: "clean" };

  const effectiveEnv = resolveOwnerQuoteEnv(params.env, params.homeDir);
  const cacheDir = resolveDefaultOwnerQuoteCacheDir(effectiveEnv);
  const scope = buildGhOutboundPassScope({
    args: params.args,
    parts: params.parts,
    ...(params.boundRepo !== undefined ? { boundRepo: params.boundRepo } : {}),
    ...(params.targetRepo !== undefined ? { targetRepo: params.targetRepo } : {}),
    ...(effectiveEnv["GH_REPO"] !== undefined ? { ghRepoEnv: effectiveEnv["GH_REPO"] } : {}),
    ...(effectiveEnv["GH_HOST"] !== undefined ? { ghHostEnv: effectiveEnv["GH_HOST"] } : {}),
    ...(params.localGitTarget !== undefined ? { localGitTarget: params.localGitTarget } : {}),
    cwd: params.cwd,
  });

  try {
    const passStatus = verifyOwnerQuotePass({ env: effectiveEnv, cacheDir, scope });
    if (passStatus === "valid") return { kind: "bypassed" };

    const findings = scanGhPartsInSession({
      roots: resolveDefaultOwnerQuoteRoots(effectiveEnv),
      cacheDir,
      excludeFile: resolveDefaultOwnerQuoteExcludeFile(effectiveEnv),
      parts: nonEmptyParts,
    });
    return finalizeFindingsOutcome({
      findings,
      cacheDir,
      scope,
      invalidPassProvided: passStatus === "invalid",
    });
  } catch (err: unknown) {
    return { kind: "error", message: formatSafeOwnerQuoteError(err, "发") };
  }
}
