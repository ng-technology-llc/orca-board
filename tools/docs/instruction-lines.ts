import { posix } from "node:path";
import {
  classifyMarkdownLines,
  maskInlineCodeSpans,
  splitMarkdownLines,
} from "../markdown-lines.ts";
import type { DocsCheckSource, DocsViolation } from "./bilingual.ts";

export const MAX_INSTRUCTION_LINES = 150;

export interface ExpandedInstructionReport {
  readonly file: string;
  readonly ownLines: number;
  readonly expandedLines: number;
  readonly importedFiles: readonly string[];
}

interface ParsedLineImports {
  readonly standalone: boolean;
  readonly targets: readonly string[];
}

const STANDALONE_AT_IMPORT = /^[ \t]*@(?:import[ \t]+)?([^\s`'"<>()[\]]+)[ \t]*$/u;
const INLINE_AT_IMPORT =
  /(?:^|[\s(（])@(import[ \t]+)?((?:~\/|\/|\.\.?\/)?[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*(?:\.[A-Za-z0-9]+)?)/gu;
const TRAILING_PUNCTUATION = /[.,;:!?。，；：！？)）]+$/u;
const FILE_EXTENSION_PATTERN = /\.[A-Za-z][A-Za-z0-9]*$/u;

function looksLikeImportTarget(rawTarget: string, hasExplicitImportKeyword: boolean): boolean {
  if (hasExplicitImportKeyword) return true;
  if (
    rawTarget.startsWith("/") ||
    rawTarget.startsWith("~/") ||
    rawTarget.startsWith("./") ||
    rawTarget.startsWith("../")
  ) {
    return true;
  }
  return FILE_EXTENSION_PATTERN.test(rawTarget);
}

function extractAtImportsFromLine(line: string): ParsedLineImports {
  const masked = maskInlineCodeSpans(line);
  const standaloneMatch = STANDALONE_AT_IMPORT.exec(masked);
  const standaloneRaw = standaloneMatch?.[1];
  if (standaloneRaw !== undefined) {
    const cleaned = standaloneRaw.replace(TRAILING_PUNCTUATION, "");
    const hasKeyword = /^[ \t]*@import[ \t]+/u.test(masked);
    if (cleaned.length > 0 && looksLikeImportTarget(cleaned, hasKeyword)) {
      return { standalone: true, targets: [cleaned] };
    }
  }

  const targets: string[] = [];
  for (const match of masked.matchAll(INLINE_AT_IMPORT)) {
    const keyword = match[1];
    const rawTarget = match[2];
    if (rawTarget === undefined) continue;
    const cleaned = rawTarget.replace(TRAILING_PUNCTUATION, "");
    if (cleaned.length > 0 && looksLikeImportTarget(cleaned, keyword !== undefined)) {
      targets.push(cleaned);
    }
  }
  return { standalone: false, targets };
}

function resolveImportPath(
  fromFile: string,
  lineNum: number,
  rawTarget: string,
  violations: DocsViolation[],
): string | null {
  if (
    rawTarget.startsWith("/") ||
    rawTarget === "~" ||
    rawTarget.startsWith("~/") ||
    rawTarget.includes("\\") ||
    rawTarget.includes("\0")
  ) {
    violations.push({
      file: fromFile,
      line: lineNum,
      message: `@ 导入 "${rawTarget}" 不能使用绝对路径、家目录路径或非法字符；请改为仓库内相对路径。`,
    });
    return null;
  }
  const baseDir = posix.dirname(fromFile);
  const joined = baseDir === "." ? rawTarget : `${baseDir}/${rawTarget}`;
  const normalized = posix.normalize(joined);
  if (
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.startsWith("/")
  ) {
    violations.push({
      file: fromFile,
      line: lineNum,
      message: `@ 导入 "${rawTarget}" 越出仓库根目录；请引用仓库内的相对路径。`,
    });
    return null;
  }
  return normalized;
}

interface ExpandParams {
  readonly file: string;
  readonly source: DocsCheckSource;
  readonly stack: readonly string[];
  readonly importedFiles: Set<string>;
  readonly violations: DocsViolation[];
}

async function expandSingleTarget(
  lineNum: number,
  rawTarget: string,
  params: ExpandParams,
): Promise<number> {
  const targetPath = resolveImportPath(params.file, lineNum, rawTarget, params.violations);
  if (targetPath === null) return 0;
  if (params.stack.includes(targetPath)) {
    const cycle = [...params.stack, targetPath].join(" -> ");
    params.violations.push({
      file: params.file,
      line: lineNum,
      message: `检测到循环 @ 导入（${cycle}）；请拆断循环引用。`,
    });
    return 0;
  }
  params.importedFiles.add(targetPath);
  const child = await expandRecursive({
    file: targetPath,
    source: params.source,
    stack: [...params.stack, targetPath],
    importedFiles: params.importedFiles,
    violations: params.violations,
  });
  if (child === null) {
    params.violations.push({
      file: params.file,
      line: lineNum,
      message: `@ 导入的目标文件 "${targetPath}" 不存在或无法读取；请修正路径或删除失效导入。`,
    });
    return 0;
  }
  return child.expandedLines;
}

async function expandRecursive(
  params: ExpandParams,
): Promise<{ readonly ownLines: number; readonly expandedLines: number } | null> {
  const raw = await params.source.readFileText(params.file);
  if (raw === null) return null;

  const lines = splitMarkdownLines(raw);
  const classified = classifyMarkdownLines(lines);
  let expandedLines = 0;

  for (const item of classified) {
    if (item.kind === "fence_delimiter" || item.kind === "code_content") {
      expandedLines += 1;
      continue;
    }
    const parsed = extractAtImportsFromLine(item.rawLine);
    if (parsed.targets.length === 0) {
      expandedLines += 1;
      continue;
    }
    if (!parsed.standalone) expandedLines += 1;
    for (const rawTarget of parsed.targets) {
      expandedLines += await expandSingleTarget(item.lineNum, rawTarget, params);
    }
  }
  return { ownLines: lines.length, expandedLines };
}

export async function checkInstructionFileLimit(
  file: string,
  source: DocsCheckSource,
  violations: DocsViolation[],
  maxLines = MAX_INSTRUCTION_LINES,
): Promise<ExpandedInstructionReport | null> {
  const importedFiles = new Set<string>();
  const result = await expandRecursive({
    file,
    source,
    stack: [file],
    importedFiles,
    violations,
  });
  if (result === null) {
    violations.push({
      file,
      line: 1,
      message: `常读说明文件 ${file} 不存在或无法读取。`,
    });
    return null;
  }

  const importedList = [...importedFiles];
  if (result.expandedLines > maxLines) {
    const importNote =
      importedList.length > 0
        ? `（自身 ${String(result.ownLines)} 行，展开 @ 导入 [${importedList.join(", ")}] 后共 ${String(result.expandedLines)} 行）`
        : `（共 ${String(result.expandedLines)} 行）`;
    violations.push({
      file,
      line: 1,
      message: `${file} 超过常读说明 ${String(maxLines)} 行上限${importNote}；请先合并旧条、把可程序检查的规矩升格为自动检查并改留一行指针，或将局部内容移到按需读的文档（见 docs/adr/0012-code-standards-layout-docs.md）。`,
    });
  }
  return {
    file,
    ownLines: result.ownLines,
    expandedLines: result.expandedLines,
    importedFiles: importedList,
  };
}
