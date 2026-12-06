import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { z } from "zod";

export const DEFAULT_GLOSSARY_PATH = "GLOSSARY.md";
export const RESEARCH_DIR_PREFIX = "docs/research/";

/**
 * 仓库相对路径校验：非空，禁止绝对路径、反斜杠、空字符以及 . / .. 路径段越界。
 */
export const RepoRelativePathSchema = z
  .string()
  .min(1)
  .refine((filePath) => {
    if (
      filePath.startsWith("/") ||
      filePath.includes("\\") ||
      filePath.includes("\0")
    ) {
      return false;
    }
    const segments = filePath.split("/");
    return !segments.some(
      (seg) => seg.length === 0 || seg === "." || seg === "..",
    );
  }, "仓库相对路径越界或包含非法字符");

export const RepoFileListSchema = z.array(RepoRelativePathSchema);

export const ScannedFileContentSchema = z.string();

export type ScanTargetKind =
  | "glossary"
  | "markdown"
  | "yaml_template"
  | "html"
  | "code";

export interface FormalTermEntry {
  readonly term: string;
  readonly line: number;
}

export interface AvoidTermEntry {
  readonly avoid: string;
  readonly replacement: string;
  readonly line: number;
}

export interface GlossaryViolation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

export interface ParsedGlossary {
  readonly formalTerms: readonly FormalTermEntry[];
  readonly avoidTerms: readonly AvoidTermEntry[];
  readonly avoidDefinitionLines: ReadonlySet<number>;
  readonly violations: readonly GlossaryViolation[];
}

export interface GlossaryCheckSource {
  readonly glossaryPath?: string;
  readonly listRepoFiles: () => Promise<readonly string[]>;
  readonly readFileText: (filePath: string) => Promise<string | null>;
}

export interface GlossaryCheckResult {
  readonly ok: boolean;
  readonly formalTermCount: number;
  readonly avoidTermCount: number;
  readonly checkedFileCount: number;
  readonly violations: readonly GlossaryViolation[];
}

interface TextSpan {
  readonly start: number;
  readonly end: number;
}

interface FormalMatchSpan extends TextSpan {
  readonly term: string;
}

interface AvoidCandidateMatch extends TextSpan {
  readonly matchedText: string;
  readonly replacement: string;
}

const TECHNICAL_JSX_ATTRIBUTES = new Set<string>([
  "action",
  "as",
  "autoComplete",
  "class",
  "className",
  "d",
  "encType",
  "fill",
  "for",
  "href",
  "htmlFor",
  "id",
  "inputMode",
  "key",
  "method",
  "name",
  "points",
  "ref",
  "rel",
  "role",
  "src",
  "srcSet",
  "stroke",
  "target",
  "to",
  "transform",
  "type",
  "viewBox",
  "xmlns",
]);

const HUMAN_FACING_ARIA_ATTRIBUTES = new Set<string>([
  "aria-description",
  "aria-label",
  "aria-placeholder",
  "aria-roledescription",
  "aria-valuetext",
]);

const HUMAN_FACING_HTML_ATTRIBUTES = new Set<string>([
  "alt",
  "aria-description",
  "aria-label",
  "aria-placeholder",
  "aria-roledescription",
  "aria-valuetext",
  "label",
  "placeholder",
  "title",
]);

function formatUnknownError(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err === "string") {
    return err;
  }
  if (err === undefined) {
    return "未知错误";
  }
  return JSON.stringify(err);
}

function isEnoentError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    err.code === "ENOENT"
  );
}

function compareCodeUnitOrder(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function isPureAsciiTerm(term: string): boolean {
  return /^[A-Za-z0-9]+$/u.test(term);
}

function isAsciiWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /^[A-Za-z0-9_]$/u.test(ch);
}

function isAsciiPathNeighbor(ch: string | undefined): boolean {
  return ch !== undefined && /^[A-Za-z0-9_.-]$/u.test(ch);
}

function isSameTerm(a: string, b: string): boolean {
  if (isPureAsciiTerm(a) && isPureAsciiTerm(b)) {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

/**
 * 判定仓库文件是否纳入词汇表检查及采用哪种扫描方式：
 * 1. 文档：根目录 .md（含 GLOSSARY.md）、docs/ 下除 docs/research/ 外的全部 .md
 * 2. 工单与 PR 模板：.github/ISSUE_TEMPLATE/ 下的 .md/.yml/.yaml 及 PR 模板 .md
 * 3. 看板与产品界面文字：index.html、src|web|apps|packages|public 下的 .html，
 *    以及 src|web|apps|packages 下的 .ts/.tsx/.js/.jsx（不含测试与 .d.ts 类型声明）
 */
export function classifyScanTarget(
  filePath: string,
  glossaryPath = DEFAULT_GLOSSARY_PATH,
): ScanTargetKind | null {
  if (filePath === glossaryPath) {
    return "glossary";
  }

  if (/^[^/]+\.md$/u.test(filePath)) {
    return "markdown";
  }

  if (filePath.startsWith("docs/") && filePath.endsWith(".md")) {
    if (filePath.startsWith(RESEARCH_DIR_PREFIX)) {
      return null;
    }
    return "markdown";
  }

  if (filePath.startsWith(".github/ISSUE_TEMPLATE/")) {
    if (filePath.endsWith(".md")) {
      return "markdown";
    }
    if (filePath.endsWith(".yml") || filePath.endsWith(".yaml")) {
      return "yaml_template";
    }
    return null;
  }

  if (
    filePath === ".github/pull_request_template.md" ||
    filePath === ".github/PULL_REQUEST_TEMPLATE.md" ||
    (filePath.startsWith(".github/PULL_REQUEST_TEMPLATE/") &&
      filePath.endsWith(".md"))
  ) {
    return "markdown";
  }

  const segments = filePath.split("/");
  if (segments.includes("__tests__")) {
    return null;
  }

  if (
    filePath === "index.html" ||
    /^(?:src|web|apps|packages|public)\/(?:.+\/)?[^/]+\.html$/u.test(filePath)
  ) {
    if (/\.(?:test|spec)\.html$/u.test(filePath)) {
      return null;
    }
    return "html";
  }

  if (
    /^(?:src|web|apps|packages)\/(?:.+\/)?[^/]+\.(?:ts|tsx|js|jsx)$/u.test(
      filePath,
    )
  ) {
    if (
      filePath.endsWith(".d.ts") ||
      /\.(?:test|spec)\.(?:ts|tsx|js|jsx)$/u.test(filePath)
    ) {
      return null;
    }
    return "code";
  }

  return null;
}

/**
 * 解析 `GLOSSARY.md`：提取全部 `**正式词**：` 与 `_别说_：` 映射，并校验词汇表自身格式与冲突。
 */
export function parseGlossary(
  glossaryPath: string,
  rawContent: string,
): ParsedGlossary {
  const content = rawContent.startsWith("\uFEFF")
    ? rawContent.slice(1)
    : rawContent;
  const lines = content.split(/\r?\n/u);

  const formalTerms: FormalTermEntry[] = [];
  const formalFirstLine = new Map<string, number>();
  const avoidTerms: AvoidTermEntry[] = [];
  const avoidDefinitionLines = new Set<number>();
  const violations: GlossaryViolation[] = [];

  let activeFence: { readonly char: "`" | "~"; readonly length: number } | null =
    null;
  let currentTerm: {
    readonly term: string;
    readonly line: number;
    hasAvoidLine: boolean;
  } | null = null;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (line === undefined) {
      continue;
    }
    const lineNum = idx + 1;

    if (activeFence !== null) {
      const closeMatch =
        activeFence.char === "`"
          ? /^ {0,3}(`{3,})[ \t]*$/u.exec(line)
          : /^ {0,3}(~{3,})[ \t]*$/u.exec(line);
      const closeMarks = closeMatch?.[1];
      if (closeMarks !== undefined && closeMarks.length >= activeFence.length) {
        activeFence = null;
      }
      continue;
    }

    const backtickFence = /^ {0,3}(`{3,})([^`]*)$/u.exec(line);
    if (backtickFence?.[1] !== undefined) {
      activeFence = { char: "`", length: backtickFence[1].length };
      continue;
    }

    const tildeFence = /^ {0,3}(~{3,})(.*)$/u.exec(line);
    if (tildeFence?.[1] !== undefined) {
      activeFence = { char: "~", length: tildeFence[1].length };
      continue;
    }

    if (/^ {0,3}#{1,6}(?:[ \t]+.*|[ \t]*)$/u.test(line)) {
      currentTerm = null;
      continue;
    }

    const termMatch = /^\*\*([^*\r\n]*)\*\*[：:][ \t]*(.*)$/u.exec(line);
    if (termMatch !== null) {
      const term = (termMatch[1] ?? "").trim();
      if (term.length === 0) {
        violations.push({
          file: glossaryPath,
          line: lineNum,
          column: 1,
          message: "词汇表正式词条名称不能为空",
        });
        currentTerm = null;
        continue;
      }

      const prevLine = formalFirstLine.get(term);
      if (prevLine !== undefined) {
        violations.push({
          file: glossaryPath,
          line: lineNum,
          column: 1,
          message: `词汇表正式词条「${term}」重复定义（首次出现在第 ${String(prevLine)} 行）`,
        });
      } else {
        formalFirstLine.set(term, lineNum);
        formalTerms.push({ term, line: lineNum });
      }

      currentTerm = { term, line: lineNum, hasAvoidLine: false };
      continue;
    }

    const avoidMatch = /^_别说_[：:][ \t]*(.*)$/u.exec(line);
    if (avoidMatch !== null) {
      avoidDefinitionLines.add(lineNum);
      if (currentTerm === null) {
        violations.push({
          file: glossaryPath,
          line: lineNum,
          column: 1,
          message: '`_别说_：` 行缺少所属的 "**正式词**：" 词条',
        });
        continue;
      }

      if (currentTerm.hasAvoidLine) {
        violations.push({
          file: glossaryPath,
          line: lineNum,
          column: 1,
          message: `词条「${currentTerm.term}」重复写了多行 \`_别说_：\`，请合并到同一行`,
        });
        continue;
      }
      currentTerm.hasAvoidLine = true;

      const rawList = (avoidMatch[1] ?? "").trim();
      if (rawList.length === 0) {
        violations.push({
          file: glossaryPath,
          line: lineNum,
          column: 1,
          message: `词条「${currentTerm.term}」的 \`_别说_：\` 列表不能为空`,
        });
        continue;
      }

      const rawItems = rawList.split(/[、，,]/u);
      for (const rawItem of rawItems) {
        const cleaned = rawItem.trim();
        if (cleaned.length === 0) {
          violations.push({
            file: glossaryPath,
            line: lineNum,
            column: 1,
            message: `词条「${currentTerm.term}」的 \`_别说_：\` 列表包含空词项`,
          });
          continue;
        }
        avoidTerms.push({
          avoid: cleaned,
          replacement: currentTerm.term,
          line: lineNum,
        });
      }
      continue;
    }

    if (
      /^[ \t]*(?:_别说_|\*别说\*|\*\*别说\*\*|别说)[ \t]*[：:]/u.test(line) ||
      /^[ \t]*_别说_(?![：:])/u.test(line)
    ) {
      avoidDefinitionLines.add(lineNum);
      violations.push({
        file: glossaryPath,
        line: lineNum,
        column: 1,
        message: '「别说」行格式错误，必须顶格写成 "_别说_：词1、词2"',
      });
    }
  }

  if (formalTerms.length === 0) {
    violations.push({
      file: glossaryPath,
      line: 1,
      column: 1,
      message: '词汇表未定义任何 "**正式词**：" 词条',
    });
  } else if (avoidTerms.length === 0 && violations.length === 0) {
    violations.push({
      file: glossaryPath,
      line: 1,
      column: 1,
      message: '词汇表未读出任何 "_别说_：" 词项',
    });
  }

  const seenAvoid = new Map<string, AvoidTermEntry>();
  for (const entry of avoidTerms) {
    const conflictingFormal = formalTerms.find((f) =>
      isSameTerm(f.term, entry.avoid),
    );
    if (conflictingFormal !== undefined) {
      violations.push({
        file: glossaryPath,
        line: entry.line,
        column: 1,
        message: `「别说」词「${entry.avoid}」本身已是正式词（第 ${String(conflictingFormal.line)} 行），请移除冲突`,
      });
      continue;
    }

    const dedupKey = isPureAsciiTerm(entry.avoid)
      ? `ascii:${entry.avoid.toLowerCase()}`
      : `raw:${entry.avoid}`;
    const prev = seenAvoid.get(dedupKey);
    if (prev !== undefined) {
      violations.push({
        file: glossaryPath,
        line: entry.line,
        column: 1,
        message: `「别说」词「${entry.avoid}」重复出现（已在第 ${String(prev.line)} 行归入「${prev.replacement}」）`,
      });
      continue;
    }
    seenAvoid.set(dedupKey, entry);
  }

  return {
    formalTerms,
    avoidTerms,
    avoidDefinitionLines,
    violations,
  };
}

/**
 * 按 CommonMark 行内代码配对规则找出单行内所有成对反引号区间。
 */
function findInlineCodeSpans(line: string): readonly TextSpan[] {
  const spans: TextSpan[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] !== "`") {
      i += 1;
      continue;
    }
    let openEnd = i;
    while (openEnd < line.length && line[openEnd] === "`") {
      openEnd += 1;
    }
    const tickCount = openEnd - i;

    let searchPos = openEnd;
    let closeStart = -1;
    while (searchPos < line.length) {
      if (line[searchPos] !== "`") {
        searchPos += 1;
        continue;
      }
      let runEnd = searchPos;
      while (runEnd < line.length && line[runEnd] === "`") {
        runEnd += 1;
      }
      if (runEnd - searchPos === tickCount) {
        closeStart = searchPos;
        break;
      }
      searchPos = runEnd;
    }

    if (closeStart === -1) {
      i = openEnd;
      continue;
    }

    const fullEnd = closeStart + tickCount;
    spans.push({ start: i, end: fullEnd });
    i = fullEnd;
  }
  return spans;
}

/**
 * 在 Markdown 行内（反引号代码区间以外）识别 `~~别说词~~`：
 * 仅当成对双波浪线删除线精确包住单个「别说」词时，视为文档点名该禁用词本身并放行。
 */
function findStrikethroughMentionSpans(
  line: string,
  avoidTerms: readonly AvoidTermEntry[],
): readonly TextSpan[] {
  const codeSpans = findInlineCodeSpans(line);
  const mentions: TextSpan[] = [];
  let i = 0;

  while (i < line.length) {
    const enclosingCode = codeSpans.find((c) => i >= c.start && i < c.end);
    if (enclosingCode !== undefined) {
      i = enclosingCode.end;
      continue;
    }

    if (line[i] !== "~") {
      i += 1;
      continue;
    }

    let openEnd = i;
    while (openEnd < line.length && line[openEnd] === "~") {
      openEnd += 1;
    }
    if (openEnd - i !== 2) {
      i = openEnd;
      continue;
    }

    let searchPos = openEnd;
    let closeStart = -1;
    while (searchPos < line.length) {
      const innerCode = codeSpans.find(
        (c) => searchPos >= c.start && searchPos < c.end,
      );
      if (innerCode !== undefined) {
        searchPos = innerCode.end;
        continue;
      }
      if (line[searchPos] !== "~") {
        searchPos += 1;
        continue;
      }
      let runEnd = searchPos;
      while (runEnd < line.length && line[runEnd] === "~") {
        runEnd += 1;
      }
      if (runEnd - searchPos === 2) {
        closeStart = searchPos;
        break;
      }
      searchPos = runEnd;
    }

    if (closeStart === -1) {
      i = openEnd;
      continue;
    }

    const inner = line.slice(openEnd, closeStart);
    const fullEnd = closeStart + 2;
    if (
      inner.length > 0 &&
      avoidTerms.some((entry) => isSameTerm(inner, entry.avoid))
    ) {
      mentions.push({ start: i, end: fullEnd });
    }
    i = fullEnd;
  }

  return mentions;
}

function findUrlSpans(text: string): readonly TextSpan[] {
  const spans: TextSpan[] = [];
  const urlPattern = /https?:\/\/[^\s)>\]"'`]+/gu;
  for (const match of text.matchAll(urlPattern)) {
    const start = match.index;
    spans.push({ start, end: start + match[0].length });
  }
  return spans;
}

function isStandaloneAsciiOccurrence(
  text: string,
  start: number,
  end: number,
): boolean {
  const prev = start > 0 ? text[start - 1] : undefined;
  const prev2 = start > 1 ? text[start - 2] : undefined;
  if (isAsciiWordChar(prev)) {
    return false;
  }
  if (prev === "." && isAsciiWordChar(prev2)) {
    return false;
  }
  if (prev === "-" && (prev2 === "-" || isAsciiWordChar(prev2))) {
    return false;
  }
  if (prev === "/" && isAsciiPathNeighbor(prev2)) {
    return false;
  }

  const next = end < text.length ? text[end] : undefined;
  const next2 = end + 1 < text.length ? text[end + 1] : undefined;
  if (isAsciiWordChar(next)) {
    return false;
  }
  if (next === "." && isAsciiWordChar(next2)) {
    return false;
  }
  if (next === "-" && (next2 === "-" || isAsciiWordChar(next2))) {
    return false;
  }
  if (next === "/" && isAsciiPathNeighbor(next2)) {
    return false;
  }

  return true;
}

function findTermOccurrences(text: string, term: string): readonly TextSpan[] {
  const spans: TextSpan[] = [];
  if (term.length === 0) {
    return spans;
  }

  if (isPureAsciiTerm(term)) {
    const pattern = new RegExp(escapeRegExp(term), "giu");
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      if (isStandaloneAsciiOccurrence(text, start, end)) {
        spans.push({ start, end });
      }
    }
    return spans;
  }

  let searchFrom = 0;
  while (searchFrom <= text.length - term.length) {
    const found = text.indexOf(term, searchFrom);
    if (found === -1) {
      break;
    }
    spans.push({ start: found, end: found + term.length });
    searchFrom = found + 1;
  }
  return spans;
}

function scanSingleLineSegment(params: {
  readonly file: string;
  readonly lineNumber: number;
  readonly columnOffset: number;
  readonly text: string;
  readonly glossary: ParsedGlossary;
  readonly allowStrikethroughMention: boolean;
  readonly skipPureAsciiAvoid: boolean;
}): readonly GlossaryViolation[] {
  const {
    file,
    lineNumber,
    columnOffset,
    text,
    glossary,
    allowStrikethroughMention,
    skipPureAsciiAvoid,
  } = params;

  if (text.trim().length === 0) {
    return [];
  }

  const urlSpans = findUrlSpans(text);
  const mentionSpans = allowStrikethroughMention
    ? findStrikethroughMentionSpans(text, glossary.avoidTerms)
    : [];

  const formalMatches: FormalMatchSpan[] = [];
  for (const formal of glossary.formalTerms) {
    for (const span of findTermOccurrences(text, formal.term)) {
      formalMatches.push({
        term: formal.term,
        start: span.start,
        end: span.end,
      });
    }
  }

  const candidates: AvoidCandidateMatch[] = [];
  for (const entry of glossary.avoidTerms) {
    if (skipPureAsciiAvoid && isPureAsciiTerm(entry.avoid)) {
      continue;
    }
    for (const span of findTermOccurrences(text, entry.avoid)) {
      if (urlSpans.some((u) => span.start < u.end && span.end > u.start)) {
        continue;
      }
      if (
        mentionSpans.some((m) => span.start >= m.start && span.end <= m.end)
      ) {
        continue;
      }

      const shieldedByFormal = formalMatches.some(
        (f) =>
          f.start < span.end &&
          f.end > span.start &&
          !(
            f.start >= span.start &&
            f.end <= span.end &&
            !isSameTerm(f.term, entry.avoid)
          ),
      );
      if (shieldedByFormal) {
        continue;
      }

      candidates.push({
        start: span.start,
        end: span.end,
        matchedText: text.slice(span.start, span.end),
        replacement: entry.replacement,
      });
    }
  }

  if (candidates.length === 0) {
    return [];
  }

  const byLengthDesc = [...candidates].sort((a, b) => {
    const lenDiff = b.end - b.start - (a.end - a.start);
    if (lenDiff !== 0) {
      return lenDiff;
    }
    return a.start - b.start;
  });

  const accepted: AvoidCandidateMatch[] = [];
  for (const cand of byLengthDesc) {
    if (accepted.some((kept) => cand.start < kept.end && cand.end > kept.start)) {
      continue;
    }
    accepted.push(cand);
  }

  accepted.sort((a, b) => a.start - b.start);

  return accepted.map((hit) => ({
    file,
    line: lineNumber,
    column: columnOffset + hit.start + 1,
    message: `出现词汇表「别说」的词「${hit.matchedText}」，请改用「${hit.replacement}」`,
  }));
}

function maskPreservingNewlines(segment: string): string {
  return segment.replace(/[^\r\n]/gu, " ");
}

function stripHtmlCommentsPreservingLayout(content: string): string {
  const closed = content.replace(/<!--[\s\S]*?-->/gu, (m) =>
    maskPreservingNewlines(m),
  );
  return closed.replace(/<!--[\s\S]*$/gu, (m) => maskPreservingNewlines(m));
}

/**
 * 扫描 Markdown 文档（以及跳过 `_别说_：` 行后的 `GLOSSARY.md` 正文）。
 * 围栏代码块内仅跳过纯英文标识符，保留中文禁用词检查；普通段落同时检查中英文禁用词。
 */
export function scanMarkdownContent(
  file: string,
  rawContent: string,
  glossary: ParsedGlossary,
  skipLines: ReadonlySet<number> = new Set<number>(),
): readonly GlossaryViolation[] {
  const hasBom = rawContent.startsWith("\uFEFF");
  const withoutBom = hasBom ? ` ${rawContent.slice(1)}` : rawContent;
  const masked = stripHtmlCommentsPreservingLayout(withoutBom);
  const lines = masked.split(/\r?\n/u);

  const violations: GlossaryViolation[] = [];
  let activeFence: { readonly char: "`" | "~"; readonly length: number } | null =
    null;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (line === undefined) {
      continue;
    }
    const lineNum = idx + 1;
    if (skipLines.has(lineNum)) {
      continue;
    }

    if (activeFence !== null) {
      const closeMatch =
        activeFence.char === "`"
          ? /^ {0,3}(`{3,})[ \t]*$/u.exec(line)
          : /^ {0,3}(~{3,})[ \t]*$/u.exec(line);
      const closeMarks = closeMatch?.[1];
      if (closeMarks !== undefined && closeMarks.length >= activeFence.length) {
        activeFence = null;
        continue;
      }

      violations.push(
        ...scanSingleLineSegment({
          file,
          lineNumber: lineNum,
          columnOffset: 0,
          text: line,
          glossary,
          allowStrikethroughMention: false,
          skipPureAsciiAvoid: true,
        }),
      );
      continue;
    }

    const backtickFence = /^ {0,3}(`{3,})([^`]*)$/u.exec(line);
    if (backtickFence?.[1] !== undefined) {
      activeFence = { char: "`", length: backtickFence[1].length };
      continue;
    }

    const tildeFence = /^ {0,3}(~{3,})(.*)$/u.exec(line);
    if (tildeFence?.[1] !== undefined) {
      activeFence = { char: "~", length: tildeFence[1].length };
      continue;
    }

    violations.push(
      ...scanSingleLineSegment({
        file,
        lineNumber: lineNum,
        columnOffset: 0,
        text: line,
        glossary,
        allowStrikethroughMention: true,
        skipPureAsciiAvoid: false,
      }),
    );
  }

  return violations;
}

/**
 * 扫描 GitHub Issue Form（`.yml` / `.yaml`）工单模板：剥离注释与 YAML 键名，检查给提单人看的文字。
 */
export function scanYamlTemplateContent(
  file: string,
  rawContent: string,
  glossary: ParsedGlossary,
): readonly GlossaryViolation[] {
  const lines = rawContent.split(/\r?\n/u);
  const violations: GlossaryViolation[] = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const rawLine = lines[idx];
    if (rawLine === undefined) {
      continue;
    }
    if (/^\s*#/u.test(rawLine)) {
      continue;
    }

    const withoutComment = rawLine.replace(/(?<=\s)#.*$/u, "");
    const maskedKey = withoutComment.replace(
      /^(\s*(?:-\s+)?[A-Za-z0-9_-]+\s*:)(?=\s|$)/u,
      (m) => " ".repeat(m.length),
    );

    violations.push(
      ...scanSingleLineSegment({
        file,
        lineNumber: idx + 1,
        columnOffset: 0,
        text: maskedKey,
        glossary,
        allowStrikethroughMention: false,
        skipPureAsciiAvoid: false,
      }),
    );
  }

  return violations;
}

function maskJsStringEscapesPreservingOffsets(rawSlice: string): string {
  return rawSlice.replace(/\\(?:["'`\\bfnrtv0])/gu, "  ");
}

function resolveScriptKind(filePath: string): ts.ScriptKind {
  if (filePath.endsWith(".tsx")) {
    return ts.ScriptKind.TSX;
  }
  if (filePath.endsWith(".jsx")) {
    return ts.ScriptKind.JSX;
  }
  if (filePath.endsWith(".js")) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function isTechnicalJsxAttributeName(attrName: string): boolean {
  if (TECHNICAL_JSX_ATTRIBUTES.has(attrName)) {
    return true;
  }
  if (attrName.startsWith("data-")) {
    return true;
  }
  if (
    attrName.startsWith("aria-") &&
    !HUMAN_FACING_ARIA_ATTRIBUTES.has(attrName)
  ) {
    return true;
  }
  return false;
}

/**
 * 通过 TypeScript AST 扫描产品与看板源码中的运行时文字（`JsxText`、字符串字面量、模板字符串片段），
 * 跳过标识符、`import`/`export` 模块路径、纯类型声明与技术型 DOM 属性，不误拦代码里的英文标识符。
 */
export function scanCodeContent(
  file: string,
  content: string,
  glossary: ParsedGlossary,
): readonly GlossaryViolation[] {
  const sourceFile = ts.createSourceFile(
    file,
    content,
    ts.ScriptTarget.Latest,
    true,
    resolveScriptKind(file),
  );

  const rawViolations: GlossaryViolation[] = [];

  function scanSourceSlice(
    sliceStart: number,
    sliceEnd: number,
    maskStringEscapes: boolean,
  ): void {
    if (sliceEnd <= sliceStart) {
      return;
    }
    const rawSlice = content.slice(sliceStart, sliceEnd);
    const prepared = maskStringEscapes
      ? maskJsStringEscapesPreservingOffsets(rawSlice)
      : rawSlice;

    let pos = 0;
    while (pos <= prepared.length) {
      const lfIndex = prepared.indexOf("\n", pos);
      const lineEnd = lfIndex === -1 ? prepared.length : lfIndex;
      const cleanEnd =
        lineEnd > pos && prepared[lineEnd - 1] === "\r" ? lineEnd - 1 : lineEnd;
      const segment = prepared.slice(pos, cleanEnd);

      if (segment.trim().length > 0) {
        const lc = sourceFile.getLineAndCharacterOfPosition(sliceStart + pos);
        rawViolations.push(
          ...scanSingleLineSegment({
            file,
            lineNumber: lc.line + 1,
            columnOffset: lc.character,
            text: segment,
            glossary,
            allowStrikethroughMention: false,
            skipPureAsciiAvoid: false,
          }),
        );
      }

      if (lfIndex === -1) {
        break;
      }
      pos = lfIndex + 1;
    }
  }

  function visit(node: ts.Node): void {
    if (
      ts.isImportDeclaration(node) ||
      ts.isExportDeclaration(node) ||
      ts.isExternalModuleReference(node) ||
      ts.isImportTypeNode(node) ||
      ts.isTypeNode(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isInterfaceDeclaration(node)
    ) {
      return;
    }

    if (ts.isJsxAttribute(node)) {
      const attrName = ts.isIdentifier(node.name)
        ? node.name.text
        : node.name.getText(sourceFile);
      if (isTechnicalJsxAttributeName(attrName)) {
        return;
      }
    }

    if (ts.isCallExpression(node)) {
      const isDynamicImport =
        node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequireCall =
        ts.isIdentifier(node.expression) && node.expression.text === "require";
      if (isDynamicImport || isRequireCall) {
        return;
      }
    }

    if (ts.isJsxText(node)) {
      scanSourceSlice(node.getFullStart(), node.getEnd(), false);
      return;
    }

    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node)
    ) {
      const isObjectKey =
        (ts.isPropertyAssignment(node.parent) ||
          ts.isPropertySignature(node.parent) ||
          ts.isMethodDeclaration(node.parent)) &&
        node.parent.name === node;
      if (isObjectKey && isPureAsciiTerm(node.text)) {
        return;
      }
      scanSourceSlice(node.getStart(sourceFile) + 1, node.getEnd() - 1, true);
      return;
    }

    if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node)) {
      scanSourceSlice(node.getStart(sourceFile) + 1, node.getEnd() - 2, true);
      return;
    }

    if (ts.isTemplateTail(node)) {
      scanSourceSlice(node.getStart(sourceFile) + 1, node.getEnd() - 1, true);
      return;
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  return rawViolations.sort((a, b) => {
    if (a.line !== b.line) {
      return a.line - b.line;
    }
    return a.column - b.column;
  });
}

function maskHtmlTagKeepingHumanAttributes(tagText: string): string {
  const maskedBase = maskPreservingNewlines(tagText);
  const attrPattern =
    /\b([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu;

  const isMetaDescription =
    /^<\s*meta\b/iu.test(tagText) &&
    /\bname\s*=\s*(?:"description"|'description')/iu.test(tagText);

  const keepSpans: TextSpan[] = [];
  for (const match of tagText.matchAll(attrPattern)) {
    const rawAttrName = match[1]?.toLowerCase() ?? "";
    const isHumanAttr =
      HUMAN_FACING_HTML_ATTRIBUTES.has(rawAttrName) ||
      (isMetaDescription && rawAttrName === "content");
    if (!isHumanAttr) {
      continue;
    }

    const fullMatch = match[0];
    const quoteChar = match[2] !== undefined ? '"' : "'";
    const valueText = match[2] ?? match[3] ?? "";
    const quoteOffsetInMatch = fullMatch.indexOf(quoteChar);
    if (quoteOffsetInMatch === -1 || valueText.length === 0) {
      continue;
    }

    const valueStart = match.index + quoteOffsetInMatch + 1;
    keepSpans.push({ start: valueStart, end: valueStart + valueText.length });
  }

  if (keepSpans.length === 0) {
    return maskedBase;
  }

  let out = "";
  let cursor = 0;
  for (const span of keepSpans) {
    out += maskedBase.slice(cursor, span.start);
    out += tagText.slice(span.start, span.end);
    cursor = span.end;
  }
  out += maskedBase.slice(cursor);
  return out;
}

/**
 * 扫描看板 `.html` 页面：检查可见正文与 `title`/`placeholder`/`alt`/`aria-label` 等文字，
 * 内联 `<script>` 交由 TypeScript AST 扫描，忽略 `<style>`、注释与技术标签属性。
 */
export function scanHtmlContent(
  file: string,
  rawContent: string,
  glossary: ParsedGlossary,
): readonly GlossaryViolation[] {
  const withoutComments = stripHtmlCommentsPreservingLayout(rawContent);
  const violations: GlossaryViolation[] = [];

  const scriptPattern = /<script\b[^>]*>([\s\S]*?)<\/script>/giu;
  for (const match of withoutComments.matchAll(scriptPattern)) {
    const fullMatch = match[0];
    const body = match[1] ?? "";
    if (body.trim().length === 0) {
      continue;
    }
    const openTagEnd = fullMatch.indexOf(">") + 1;
    const bodyStart = match.index + openTagEnd;
    const prefixMasked = maskPreservingNewlines(
      withoutComments.slice(0, bodyStart),
    );
    const suffixMasked = maskPreservingNewlines(
      withoutComments.slice(bodyStart + body.length),
    );
    violations.push(
      ...scanCodeContent(
        `${file}.inline.tsx`,
        `${prefixMasked}${body}${suffixMasked}`,
        glossary,
      ).map((v) => ({
        ...v,
        file,
      })),
    );
  }

  const withoutScriptsAndStyles = withoutComments
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, (m) =>
      maskPreservingNewlines(m),
    )
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/giu, (m) =>
      maskPreservingNewlines(m),
    );

  const visibleOnly = withoutScriptsAndStyles.replace(/<[^>]+>/gu, (tag) =>
    maskHtmlTagKeepingHumanAttributes(tag),
  );

  const lines = visibleOnly.split(/\r?\n/u);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (line === undefined) {
      continue;
    }
    violations.push(
      ...scanSingleLineSegment({
        file,
        lineNumber: idx + 1,
        columnOffset: 0,
        text: line,
        glossary,
        allowStrikethroughMention: false,
        skipPureAsciiAvoid: false,
      }),
    );
  }

  return violations.sort((a, b) => {
    if (a.line !== b.line) {
      return a.line - b.line;
    }
    return a.column - b.column;
  });
}

export async function checkGlossary(
  source: GlossaryCheckSource,
): Promise<GlossaryCheckResult> {
  const glossaryPath = RepoRelativePathSchema.parse(
    source.glossaryPath ?? DEFAULT_GLOSSARY_PATH,
  );

  let rawGlossaryText: string | null;
  try {
    rawGlossaryText = await source.readFileText(glossaryPath);
  } catch (err: unknown) {
    return {
      ok: false,
      formalTermCount: 0,
      avoidTermCount: 0,
      checkedFileCount: 0,
      violations: [
        {
          file: glossaryPath,
          line: 1,
          column: 1,
          message: `读取词汇表失败：${formatUnknownError(err)}`,
        },
      ],
    };
  }

  if (rawGlossaryText === null) {
    return {
      ok: false,
      formalTermCount: 0,
      avoidTermCount: 0,
      checkedFileCount: 0,
      violations: [
        {
          file: glossaryPath,
          line: 1,
          column: 1,
          message: `词汇表文件 ${glossaryPath} 不存在或不是可读文本文件`,
        },
      ],
    };
  }

  const glossaryText = ScannedFileContentSchema.parse(rawGlossaryText);
  const glossary = parseGlossary(glossaryPath, glossaryText);
  const violations: GlossaryViolation[] = [...glossary.violations];

  if (glossary.formalTerms.length === 0 || glossary.avoidTerms.length === 0) {
    return {
      ok: false,
      formalTermCount: glossary.formalTerms.length,
      avoidTermCount: glossary.avoidTerms.length,
      checkedFileCount: 0,
      violations,
    };
  }

  const allFiles = RepoFileListSchema.parse(await source.listRepoFiles());
  const uniqueSortedFiles = [...new Set([glossaryPath, ...allFiles])].sort(
    compareCodeUnitOrder,
  );

  let checkedFileCount = 0;
  for (const filePath of uniqueSortedFiles) {
    const targetKind = classifyScanTarget(filePath, glossaryPath);
    if (targetKind === null) {
      continue;
    }

    let content: string | null;
    if (filePath === glossaryPath) {
      content = glossaryText;
    } else {
      try {
        const raw = await source.readFileText(filePath);
        content = raw === null ? null : ScannedFileContentSchema.parse(raw);
      } catch (err: unknown) {
        violations.push({
          file: filePath,
          line: 1,
          column: 1,
          message: `读取待检文件失败：${formatUnknownError(err)}`,
        });
        continue;
      }
    }

    if (content === null) {
      continue;
    }

    checkedFileCount += 1;

    switch (targetKind) {
      case "glossary":
        violations.push(
          ...scanMarkdownContent(
            filePath,
            content,
            glossary,
            glossary.avoidDefinitionLines,
          ),
        );
        break;
      case "markdown":
        violations.push(...scanMarkdownContent(filePath, content, glossary));
        break;
      case "yaml_template":
        violations.push(
          ...scanYamlTemplateContent(filePath, content, glossary),
        );
        break;
      case "html":
        violations.push(...scanHtmlContent(filePath, content, glossary));
        break;
      case "code":
        violations.push(...scanCodeContent(filePath, content, glossary));
        break;
    }
  }

  return {
    ok: violations.length === 0,
    formalTermCount: glossary.formalTerms.length,
    avoidTermCount: glossary.avoidTerms.length,
    checkedFileCount,
    violations,
  };
}

function runCommandBuffer(
  command: string,
  args: readonly string[],
  cwd: string,
): Promise<Buffer> {
  return new Promise<Buffer>((resolvePromise, rejectPromise) => {
    execFile(
      command,
      args,
      { cwd, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error !== null) {
          const stderrText = new TextDecoder("utf-8", { fatal: false })
            .decode(stderr)
            .trim();
          rejectPromise(
            new Error(stderrText.length > 0 ? stderrText : error.message, {
              cause: error,
            }),
          );
          return;
        }
        resolvePromise(stdout);
      },
    );
  });
}

export function createDefaultSource(
  cwd: string,
  glossaryPath = DEFAULT_GLOSSARY_PATH,
): GlossaryCheckSource {
  return {
    glossaryPath,

    listRepoFiles: async () => {
      const stdout = await runCommandBuffer(
        "git",
        ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        cwd,
      );
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(stdout);
      const rawPaths = [
        ...new Set(decoded.split("\0").filter((entry) => entry.length > 0)),
      ].sort(compareCodeUnitOrder);
      return RepoFileListSchema.parse(rawPaths);
    },

    readFileText: async (filePath) => {
      const validatedPath = RepoRelativePathSchema.parse(filePath);
      const fullPath = join(cwd, validatedPath);
      let stats;
      try {
        stats = await lstat(fullPath);
      } catch (err: unknown) {
        if (isEnoentError(err)) {
          return null;
        }
        throw err;
      }
      if (!stats.isFile()) {
        return null;
      }
      const buffer = await readFile(fullPath);
      if (buffer.includes(0)) {
        return null;
      }
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
      return ScannedFileContentSchema.parse(decoded);
    },
  };
}

export function formatViolationReport(
  violations: readonly GlossaryViolation[],
): string {
  return violations
    .map((v) => `${v.file}:${String(v.line)}:${String(v.column)}: ${v.message}`)
    .join("\n");
}

async function runCli(): Promise<void> {
  const result = await checkGlossary(createDefaultSource(process.cwd()));
  if (!result.ok) {
    process.stderr.write(
      `词汇表「别说」的词检查未通过，共 ${String(result.violations.length)} 处问题：\n${formatViolationReport(result.violations)}\n`,
    );
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `词汇表「别说」的词检查通过：已从 ${DEFAULT_GLOSSARY_PATH} 读入 ${String(result.formalTermCount)} 个正式词、${String(result.avoidTermCount)} 个「别说」词，扫描 ${String(result.checkedFileCount)} 个文件。\n`,
  );
}

const entryArg = process.argv[1];
if (
  entryArg !== undefined &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entryArg)
) {
  runCli().catch((err: unknown) => {
    process.stderr.write(
      `词汇表「别说」的词检查执行失败：${formatUnknownError(err)}\n`,
    );
    process.exitCode = 1;
  });
}
