import type { ScanSourceLine } from "./types.ts";

export const BLOCK_SEPARATOR_LINES = 6;

export interface ScanPayloadLocation {
  readonly location: string;
  readonly isPath: boolean;
}

export interface BuiltScanPayload {
  readonly buffer: Buffer;
  readonly locate: (line: number | undefined) => string;
  readonly locateMeta: (line: number | undefined) => ScanPayloadLocation;
}

/**
 * Adds spaces around common punctuation and ASCII/non-ASCII boundaries so
 * gitleaks rules are not defeated by trailing periods, quotes, or CJK text.
 */
export function normalizeLineForScan(line: string): string {
  return line
    .replace(/[\ufeff\ufffe]/g, " ")
    .replace(/(?<![A-Za-z0-9_-])\.|\.(?![A-Za-z0-9_-])/g, " . ")
    .replace(/[,()[\]{}:!?<>|*~/&=]/g, " $& ")
    .replace(/([\x21-\x7e])(\P{ASCII})/gu, "$1 $2")
    .replace(/(\P{ASCII})([\x21-\x7e])/gu, "$1 $2");
}

/**
 * Separates underscores into word boundaries so RE2 \b rules (e.g. private words)
 * match tokens embedded in snake_case identifiers like host_<word>_prod.
 */
export function normalizeUnderscoreBoundary(line: string): string {
  return normalizeLineForScan(line).replace(/_/g, " _ ");
}

function appendPayloadBlock(
  block: readonly ScanSourceLine[],
  outLines: string[],
  locations: ScanPayloadLocation[],
  unknownLabel: string,
): void {
  if (block.length === 0) return;
  if (outLines.length > 0) {
    for (let k = 0; k < BLOCK_SEPARATOR_LINES; k += 1) {
      outLines.push("");
      locations.push({ location: unknownLabel, isPath: false });
    }
  }
  for (const item of block) {
    outLines.push(item.text);
    locations.push({ location: item.location, isPath: item.isPath === true });
  }
}

function pushNulVariants(
  clean: string,
  location: string,
  isPath: boolean,
  nulStrippedBlock: ScanSourceLine[],
): void {
  const stripped = clean.replace(/\0/g, "");
  nulStrippedBlock.push({ text: stripped, location, isPath });
  const strippedNorm = normalizeLineForScan(stripped);
  if (strippedNorm !== stripped) {
    nulStrippedBlock.push({ text: strippedNorm, location, isPath });
  }
  if (stripped.includes("_")) {
    const strippedUnderscore = normalizeUnderscoreBoundary(stripped);
    if (strippedUnderscore !== stripped && strippedUnderscore !== strippedNorm) {
      nulStrippedBlock.push({ text: strippedUnderscore, location, isPath });
    }
  }
}

/**
 * Builds a gitleaks scan buffer with contiguous blocks in order:
 * 1) contiguous raw lines (preserving line offsets for multi-line rules)
 * 2) punctuation/CJK normalized copy
 * 3) underscore-boundary normalized copy (for \b private word rules)
 * 4) NUL-stripped copies (for binary/NUL-injected payloads)
 */
export function buildScanPayload(
  lines: readonly ScanSourceLine[],
  options?: {
    readonly unknownLocationLabel?: string;
    readonly formatFallbackLine?: (line: number) => string;
  },
): BuiltScanPayload {
  const unknownLabel = options?.unknownLocationLabel ?? "unknown";
  const formatFallbackLine =
    options?.formatFallbackLine ?? ((line: number) => `line ${String(line)}`);

  const rawBlock: ScanSourceLine[] = [];
  const normBlock: ScanSourceLine[] = [];
  const underscoreBlock: ScanSourceLine[] = [];
  const nulStrippedBlock: ScanSourceLine[] = [];
  let hasNormDiff = false;

  for (const entry of lines) {
    const clean = entry.text.endsWith("\r") ? entry.text.slice(0, -1) : entry.text;
    const isPath = entry.isPath === true;
    const safeRaw = clean.includes("\0") ? clean.replace(/\0/g, " ") : clean;
    rawBlock.push({ text: safeRaw, location: entry.location, isPath });

    const norm = normalizeLineForScan(safeRaw);
    if (norm !== safeRaw) hasNormDiff = true;
    normBlock.push({ text: norm, location: entry.location, isPath });

    if (safeRaw.includes("_")) {
      underscoreBlock.push({
        text: normalizeUnderscoreBoundary(safeRaw),
        location: entry.location,
        isPath,
      });
    }

    if (clean.includes("\0")) {
      pushNulVariants(clean, entry.location, isPath, nulStrippedBlock);
    }
  }

  const outLines: string[] = [];
  const locations: ScanPayloadLocation[] = [];
  if (rawBlock.some((item) => item.text.length > 0)) {
    appendPayloadBlock(rawBlock, outLines, locations, unknownLabel);
    if (hasNormDiff) appendPayloadBlock(normBlock, outLines, locations, unknownLabel);
    appendPayloadBlock(underscoreBlock, outLines, locations, unknownLabel);
    appendPayloadBlock(nulStrippedBlock, outLines, locations, unknownLabel);
  }

  const locateMeta = (line: number | undefined): ScanPayloadLocation => {
    if (line === undefined || line <= 0) {
      return { location: unknownLabel, isPath: false };
    }
    return locations[line - 1] ?? { location: formatFallbackLine(line), isPath: false };
  };

  return {
    buffer: Buffer.from(outLines.length > 0 ? `${outLines.join("\n")}\n` : "", "utf8"),
    locate: (line) => locateMeta(line).location,
    locateMeta,
  };
}
