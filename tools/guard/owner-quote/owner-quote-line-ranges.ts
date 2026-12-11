import type { OwnerQuoteCheckResult } from "@orca-board/leak-scan";

export interface NumberedLine {
  readonly lineNumber: number;
  readonly text: string;
}

export interface LineRange {
  readonly startLine: number;
  readonly endLine: number;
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

export function formatLineRangeLabel(range: LineRange): string {
  return range.startLine === range.endLine
    ? `第 ${String(range.startLine)} 行`
    : `第 ${String(range.startLine)}-${String(range.endLine)} 行`;
}
