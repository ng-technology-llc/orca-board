import type { ScanSourceLine } from "./types.ts";

export const BLOCK_SEPARATOR_LINES = 6;

/**
 * 为仅用于扫描的副本在常见标点与非 ASCII 字符交界处补空格，
 * 避免 gitleaks 规则因紧贴句号、逗号、括号、Markdown/URL 符号或中文而漏检。
 */
export function normalizeLineForScan(line: string): string {
  return line
    .replace(/[\ufeff\ufffe]/g, " ")
    .replace(/(?<![A-Za-z0-9_-])\.|\.(?![A-Za-z0-9_-])/g, " . ")
    .replace(/[,()[\]{}:!?<>|*~/&=]/g, " $& ")
    .replace(/([\x21-\x7e])(\P{ASCII})/gu, "$1 $2")
    .replace(/(\P{ASCII})([\x21-\x7e])/gu, "$1 $2");
}

function appendPayloadBlock(
  block: readonly ScanSourceLine[],
  outLines: string[],
  locations: string[],
): void {
  if (block.length === 0) return;
  if (outLines.length > 0) {
    for (let k = 0; k < BLOCK_SEPARATOR_LINES; k += 1) {
      outLines.push("");
      locations.push("位置未知");
    }
  }
  for (const item of block) {
    outLines.push(item.text);
    locations.push(item.location);
  }
}

function pushNulVariants(
  clean: string,
  location: string,
  nulStrippedBlock: ScanSourceLine[],
): void {
  const stripped = clean.replace(/\0/g, "");
  nulStrippedBlock.push({ text: stripped, location });
  const strippedNorm = normalizeLineForScan(stripped);
  if (strippedNorm !== stripped) {
    nulStrippedBlock.push({ text: strippedNorm, location });
  }
}

/**
 * 把待查行拼成喂给 gitleaks 的缓冲：
 * 原文区块完整连续在前（保持原本行距，避免拉断跨行规则），
 * 标点/中文规整副本区块与去 NUL 区块分别附在后面并映射回精确来源位置。
 */
export function buildScanPayload(lines: readonly ScanSourceLine[]): {
  readonly buffer: Buffer;
  readonly locate: (line: number | undefined) => string;
} {
  const rawBlock: ScanSourceLine[] = [];
  const normBlock: ScanSourceLine[] = [];
  const nulStrippedBlock: ScanSourceLine[] = [];
  let hasNormDiff = false;

  for (const entry of lines) {
    const clean = entry.text.endsWith("\r") ? entry.text.slice(0, -1) : entry.text;
    const safeRaw = clean.includes("\0") ? clean.replace(/\0/g, " ") : clean;
    rawBlock.push({ text: safeRaw, location: entry.location });

    const norm = normalizeLineForScan(safeRaw);
    if (norm !== safeRaw) hasNormDiff = true;
    normBlock.push({ text: norm, location: entry.location });

    if (clean.includes("\0")) {
      pushNulVariants(clean, entry.location, nulStrippedBlock);
    }
  }

  const outLines: string[] = [];
  const locations: string[] = [];
  if (rawBlock.some((item) => item.text.length > 0)) {
    appendPayloadBlock(rawBlock, outLines, locations);
    if (hasNormDiff) appendPayloadBlock(normBlock, outLines, locations);
    appendPayloadBlock(nulStrippedBlock, outLines, locations);
  }

  return {
    buffer: Buffer.from(outLines.length > 0 ? `${outLines.join("\n")}\n` : "", "utf8"),
    locate: (line) => {
      if (line === undefined || line <= 0) return "位置未知";
      return locations[line - 1] ?? `第 ${String(line)} 行`;
    },
  };
}
