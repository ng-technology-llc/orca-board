import {
  classifyMarkdownLines,
  maskInlineCodeSpans,
  splitMarkdownLines,
  type ClassifiedMarkdownLine,
} from "./markdown-lines.ts";
import { compareCodeUnitOrder } from "../../quality/check-shared.ts";

export interface DocsViolation {
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

export interface DocsCheckSource {
  readonly listFiles: () => Promise<readonly string[]>;
  readonly readFileText: (filePath: string) => Promise<string | null>;
}

interface HeadingItem {
  readonly line: number;
  readonly level: number;
  readonly title: string;
}

const README_EN_PATH = "README.md";
const README_ZH_PATH = "README.zh-CN.md";
const GUIDE_PREFIX = "docs/guide/";
const GUIDE_EN_PREFIX = "docs/guide/en/";
const GUIDE_ZH_PREFIX = "docs/guide/zh-CN/";

const HAN_CHAR_PATTERN = /\p{Script=Han}/u;
const ZH_LINK_PATTERN = /\[[^\]]*\]\(([^)]*(?:README\.zh-CN\.md|zh-CN\/)[^)]*)\)/gu;

function extractHeadings(
  file: string,
  content: string,
  violations: DocsViolation[],
): readonly HeadingItem[] {
  const classified: readonly ClassifiedMarkdownLine[] = classifyMarkdownLines(
    splitMarkdownLines(content),
  );
  const headings: HeadingItem[] = [];
  for (const item of classified) {
    if (item.kind !== "heading") continue;
    if (item.titleText.length === 0) {
      violations.push({
        file,
        line: item.lineNum,
        message: "Markdown 标题文字不能为空；请补齐标题文字或删掉空标题行。",
      });
    }
    headings.push({
      line: item.lineNum,
      level: item.level,
      title: item.titleText,
    });
  }
  return headings;
}

function hasMarkdownLinkTo(line: string, targetFile: string): boolean {
  const escaped = targetFile.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const pattern = new RegExp(`\\[[^\\]]+\\]\\((?:\\.\\/)?${escaped}(?:#[^)]*)?\\)`, "u");
  return pattern.test(line);
}

function checkEnglishDocHasNoChinese(
  file: string,
  content: string,
  violations: DocsViolation[],
): void {
  const classified = classifyMarkdownLines(splitMarkdownLines(content));
  for (const item of classified) {
    if (item.kind === "fence_delimiter" || item.kind === "code_content") continue;
    const withoutCode = maskInlineCodeSpans(item.rawLine);
    const withoutZhLinks = withoutCode.replace(ZH_LINK_PATTERN, "");
    if (HAN_CHAR_PATTERN.test(withoutZhLinks)) {
      violations.push({
        file,
        line: item.lineNum,
        message:
          "英文文档除指向中文版的语言切换链接外不应包含中文字符；请改写为英文，中文说明放对应 zh-CN 文档。",
      });
    }
  }
}

function compareHeadingStructure(
  enFile: string,
  enContent: string,
  zhFile: string,
  zhContent: string,
  violations: DocsViolation[],
): void {
  const enHeadings = extractHeadings(enFile, enContent, violations);
  const zhHeadings = extractHeadings(zhFile, zhContent, violations);

  if (enHeadings.length === 0) {
    violations.push({
      file: enFile,
      line: 1,
      message: `英文文档缺少标题；请与 ${zhFile} 保持一致的标题结构。`,
    });
  }
  if (zhHeadings.length === 0) {
    violations.push({
      file: zhFile,
      line: 1,
      message: `中文文档缺少标题；请与 ${enFile} 保持一致的标题结构。`,
    });
  }

  const minLen = Math.min(enHeadings.length, zhHeadings.length);
  for (let i = 0; i < minLen; i += 1) {
    const enH = enHeadings[i];
    const zhH = zhHeadings[i];
    if (enH === undefined || zhH === undefined) continue;
    if (enH.level !== zhH.level) {
      violations.push({
        file: zhFile,
        line: zhH.line,
        message: `第 ${String(i + 1)} 个标题层级不对齐：${enFile}:${String(enH.line)} 是 H${String(enH.level)}（"${enH.title}"），而 ${zhFile}:${String(zhH.line)} 是 H${String(zhH.level)}（"${zhH.title}"）；请把中英文标题层级对齐。`,
      });
      return;
    }
  }

  if (enHeadings.length !== zhHeadings.length) {
    violations.push({
      file: zhFile,
      line: zhHeadings.at(-1)?.line ?? 1,
      message: `中英文标题数量不一致：${enFile} 有 ${String(enHeadings.length)} 个标题，${zhFile} 有 ${String(zhHeadings.length)} 个标题；请核对双方章节并补齐缺失标题。`,
    });
  }
}

export async function checkReadmePair(
  source: DocsCheckSource,
  violations: DocsViolation[],
): Promise<void> {
  const [enRaw, zhRaw] = await Promise.all([
    source.readFileText(README_EN_PATH),
    source.readFileText(README_ZH_PATH),
  ]);
  if (enRaw === null) {
    violations.push({
      file: README_EN_PATH,
      line: 1,
      message: `缺少英文首页说明 ${README_EN_PATH}；请按 ADR 0012 创建并在第一行链向 ${README_ZH_PATH}。`,
    });
  }
  if (zhRaw === null) {
    violations.push({
      file: README_ZH_PATH,
      line: 1,
      message: `缺少中文首页说明 ${README_ZH_PATH}；请按 ADR 0012 创建并在第一行链向 ${README_EN_PATH}。`,
    });
  }
  if (enRaw === null || zhRaw === null) return;

  const enFirstLine = splitMarkdownLines(enRaw)[0] ?? "";
  const zhFirstLine = splitMarkdownLines(zhRaw)[0] ?? "";
  if (!hasMarkdownLinkTo(enFirstLine, README_ZH_PATH)) {
    violations.push({
      file: README_EN_PATH,
      line: 1,
      message: `${README_EN_PATH} 第一行必须包含指向 ${README_ZH_PATH} 的链接（例如 \`[简体中文](README.zh-CN.md)\`）。`,
    });
  }
  if (!hasMarkdownLinkTo(zhFirstLine, README_EN_PATH)) {
    violations.push({
      file: README_ZH_PATH,
      line: 1,
      message: `${README_ZH_PATH} 第一行必须包含指向 ${README_EN_PATH} 的链接（例如 \`[English](README.md)\`）。`,
    });
  }
  checkEnglishDocHasNoChinese(README_EN_PATH, enRaw, violations);
  if (!HAN_CHAR_PATTERN.test(zhRaw)) {
    violations.push({
      file: README_ZH_PATH,
      line: 1,
      message: `${README_ZH_PATH} 未包含中文正文；请填写中文版说明，不要直接复制英文。`,
    });
  }
  compareHeadingStructure(README_EN_PATH, enRaw, README_ZH_PATH, zhRaw, violations);
}

function collectGuideRelativePaths(
  sortedFiles: readonly string[],
  violations: DocsViolation[],
): { readonly enRel: ReadonlySet<string>; readonly zhRel: ReadonlySet<string> } {
  const enRel = new Set<string>();
  const zhRel = new Set<string>();
  for (const filePath of sortedFiles) {
    if (!filePath.startsWith(GUIDE_PREFIX)) continue;
    if (filePath.startsWith(GUIDE_EN_PREFIX)) {
      if (filePath.endsWith(".md")) enRel.add(filePath.slice(GUIDE_EN_PREFIX.length));
      continue;
    }
    if (filePath.startsWith(GUIDE_ZH_PREFIX)) {
      if (filePath.endsWith(".md")) zhRel.add(filePath.slice(GUIDE_ZH_PREFIX.length));
      continue;
    }
    violations.push({
      file: filePath,
      line: 1,
      message: `docs/guide/ 下只允许放在 docs/guide/en/ 与 docs/guide/zh-CN/ 两个语言目录中；请移动 ${filePath}。`,
    });
  }
  return { enRel, zhRel };
}

function pairGuidePaths(
  enRel: ReadonlySet<string>,
  zhRel: ReadonlySet<string>,
  violations: DocsViolation[],
): readonly string[] {
  const paired: string[] = [];
  for (const rel of [...enRel].sort(compareCodeUnitOrder)) {
    if (!zhRel.has(rel)) {
      violations.push({
        file: `${GUIDE_ZH_PREFIX}${rel}`,
        line: 1,
        message: `缺少与 ${GUIDE_EN_PREFIX}${rel} 对应的中文指南；请创建 ${GUIDE_ZH_PREFIX}${rel} 并对齐标题结构。`,
      });
    } else {
      paired.push(rel);
    }
  }
  for (const rel of [...zhRel].sort(compareCodeUnitOrder)) {
    if (!enRel.has(rel)) {
      violations.push({
        file: `${GUIDE_EN_PREFIX}${rel}`,
        line: 1,
        message: `缺少与 ${GUIDE_ZH_PREFIX}${rel} 对应的英文指南；请创建 ${GUIDE_EN_PREFIX}${rel} 并对齐标题结构。`,
      });
    }
  }
  return paired;
}

export async function checkBilingualGuides(
  sortedFiles: readonly string[],
  source: DocsCheckSource,
  violations: DocsViolation[],
): Promise<number> {
  const { enRel, zhRel } = collectGuideRelativePaths(sortedFiles, violations);
  if (enRel.size === 0 && zhRel.size === 0) {
    violations.push({
      file: GUIDE_PREFIX,
      line: 1,
      message: `缺少对外双语说明：请在 ${GUIDE_EN_PREFIX} 与 ${GUIDE_ZH_PREFIX} 下成对创建 Markdown 文档（如 index.md）。`,
    });
    return 0;
  }

  const paired = pairGuidePaths(enRel, zhRel, violations);
  for (const rel of paired) {
    const enPath = `${GUIDE_EN_PREFIX}${rel}`;
    const zhPath = `${GUIDE_ZH_PREFIX}${rel}`;
    const [enRaw, zhRaw] = await Promise.all([
      source.readFileText(enPath),
      source.readFileText(zhPath),
    ]);
    if (enRaw === null || zhRaw === null) {
      violations.push({
        file: enRaw === null ? enPath : zhPath,
        line: 1,
        message: `无法读取指南文档 ${enRaw === null ? enPath : zhPath}；请确认为合法 UTF-8 文件。`,
      });
      continue;
    }
    checkEnglishDocHasNoChinese(enPath, enRaw, violations);
    if (!HAN_CHAR_PATTERN.test(zhRaw)) {
      violations.push({
        file: zhPath,
        line: 1,
        message: `${zhPath} 未包含中文正文；请填写中文版使用指南，不要直接复制英文。`,
      });
    }
    compareHeadingStructure(enPath, enRaw, zhPath, zhRaw, violations);
  }
  return paired.length;
}
