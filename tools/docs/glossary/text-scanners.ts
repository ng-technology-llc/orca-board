import { isFenceClose, matchFenceOpen, type FenceState } from "../guides/markdown-lines.ts";
import { scanSingleLineSegment } from "./segment-scanner.ts";
import {
  getGlossaryMatcher,
  stripHtmlCommentsPreservingLayout,
  type GlossaryViolation,
  type ParsedGlossary,
} from "./types.ts";

/**
 * 扫描 Markdown 文档（以及跳过 `_别说_：` 行后的 `GLOSSARY.md` 正文）。
 */
export function scanMarkdownContent(
  file: string,
  rawContent: string,
  glossary: ParsedGlossary,
  skipLines: ReadonlySet<number> = new Set<number>(),
): readonly GlossaryViolation[] {
  const matcher = getGlossaryMatcher(glossary);
  if (matcher.canPrefilterRawText && !matcher.mayContainAvoid(rawContent, false)) {
    return [];
  }
  const withoutBom = rawContent.startsWith("\uFEFF") ? ` ${rawContent.slice(1)}` : rawContent;
  const lines = stripHtmlCommentsPreservingLayout(withoutBom).split(/\r?\n/u);
  const violations: GlossaryViolation[] = [];
  let activeFence: FenceState | null = null;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (line === undefined) continue;
    const lineNum = idx + 1;
    if (skipLines.has(lineNum)) continue;

    if (activeFence !== null) {
      if (isFenceClose(line, activeFence)) {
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

    const opened = matchFenceOpen(line);
    if (opened !== null) {
      activeFence = opened;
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
  const matcher = getGlossaryMatcher(glossary);
  if (matcher.canPrefilterRawText && !matcher.mayContainAvoid(rawContent, false)) {
    return [];
  }
  const lines = rawContent.split(/\r?\n/u);
  const violations: GlossaryViolation[] = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const rawLine = lines[idx];
    if (rawLine === undefined || /^\s*#/u.test(rawLine)) continue;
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
