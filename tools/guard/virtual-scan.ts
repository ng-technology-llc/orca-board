import {
  extractGitCommitFiles as extractGitCommitFilesCore,
  extractGitStagedFiles as extractGitStagedFilesCore,
  extractPrePushFiles as extractPrePushFilesCore,
  parseDiffAddedLines as parseDiffAddedLinesCore,
  parseDiffEntries as parseDiffEntriesCore,
  scanLines,
  scanVirtualFiles,
  type DiffLocationFormatter,
  type ExtractFilesOutcome,
  type GitExecContext,
  type LeakCategory,
  type LeakFinding,
  type LeakScanResult,
  type PrePushUpdate,
  type ScanSourceLine,
  type ScanVirtualFile,
} from "@orca-board/leak-scan";
import type { LinesScanResult } from "./types.ts";

export type { ExtractFilesOutcome };

const ZH_DIFF_FORMATTER: DiffLocationFormatter = {
  filePrefix: (prefix, filePath) => `${prefix}文件 ${filePath}`,
  fileLine: (prefix, filePath, lineNumber) =>
    `${prefix}文件 ${filePath} 第 ${String(lineNumber)} 行`,
};

export function parseDiffEntries(
  diffText: string,
  locationPrefix: string,
): readonly ScanVirtualFile[] {
  return parseDiffEntriesCore(diffText, locationPrefix, ZH_DIFF_FORMATTER);
}

export function parseDiffAddedLines(
  diffText: string,
  locationPrefix: string,
): readonly ScanSourceLine[] {
  return parseDiffAddedLinesCore(diffText, locationPrefix, ZH_DIFF_FORMATTER);
}

export function extractGitStagedFiles(params: GitExecContext): Promise<ExtractFilesOutcome> {
  return extractGitStagedFilesCore({ ...params, diffFormatter: ZH_DIFF_FORMATTER });
}

export function extractGitCommitFiles(
  params: GitExecContext & { readonly revArgs: readonly string[] },
): Promise<ExtractFilesOutcome> {
  return extractGitCommitFilesCore({ ...params, diffFormatter: ZH_DIFF_FORMATTER });
}

export function extractPrePushFiles(params: {
  readonly updates: readonly PrePushUpdate[];
  readonly remoteName?: string;
  readonly gitBin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<ExtractFilesOutcome> {
  return extractPrePushFilesCore({ ...params, diffFormatter: ZH_DIFF_FORMATTER });
}

function categoryToZhLabel(category: LeakCategory | undefined): string {
  return category === "private_word" ? "本机私人词规则" : "默认密钥规则";
}

function formatZhFinding(finding: LeakFinding): string {
  const source = categoryToZhLabel(finding.category);
  const desc =
    finding.description !== undefined && finding.description.length > 0
      ? `（${finding.description}）`
      : "";
  const loc = finding.location === "unknown" ? "位置未知" : finding.location;
  return `- [${source}] 规则 ${finding.ruleId}${desc}，位置：${loc}（匹配内容已打码）`;
}

function toLinesScanResult(result: LeakScanResult): LinesScanResult {
  switch (result.kind) {
    case "clean":
      return { kind: "clean" };
    case "missing_binary":
      return { kind: "missing_binary" };
    case "error":
      return {
        kind: "error",
        message: `${categoryToZhLabel(result.category)}扫描失败（${result.message}）`,
      };
    case "leaks":
      return { kind: "leaks", findings: result.findings.map(formatZhFinding) };
  }
}

export async function scanVirtualFilesWithGitleaks(params: {
  readonly files: readonly ScanVirtualFile[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin: string;
  readonly defaultConfigPath?: string;
  readonly privateConfigPath?: string;
  readonly timeoutMs?: number;
}): Promise<LinesScanResult> {
  return toLinesScanResult(await scanVirtualFiles(params));
}

export async function scanLinesWithGitleaks(params: {
  readonly lines: readonly ScanSourceLine[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin: string;
  readonly defaultConfigPath?: string;
  readonly privateConfigPath?: string;
  readonly timeoutMs?: number;
}): Promise<LinesScanResult> {
  return toLinesScanResult(await scanLines(params));
}
