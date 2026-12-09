import { BLOCK_SEPARATOR_LINES, type ScanPayloadLocation } from "./payload.ts";
import {
  formatPathToken,
  type GitleaksFinding,
  type GitleaksScanOutcome,
  type LeakCategory,
  type LeakFinding,
  type LeakScanResult,
  type ScanSourceLine,
  type ScanVirtualFile,
} from "../shared/types.ts";

const GITLEAKS_CONTROL_BASENAMES: ReadonlySet<string> = new Set([
  ".gitleaksignore",
  ".gitleaks.toml",
  "gitleaks.toml",
]);

export interface MaterializedFile {
  readonly safeRel: string;
  readonly safePathLocation: string;
  readonly lines: ScanSourceLine[];
}

export interface ScanBatch {
  readonly usedPaths: Set<string>;
  readonly items: MaterializedFile[];
}

export interface MappedFileMeta {
  readonly safePathLocation: string;
  readonly locateMeta: (line: number | undefined) => ScanPayloadLocation;
}

export interface MaterializeResult {
  readonly files: readonly MaterializedFile[];
  readonly relPathTokens: ReadonlyMap<string, string>;
}

function buildSafePathLocation(entry: ScanVirtualFile, relPath: string): string {
  const token = formatPathToken(relPath);
  const safePrefix = entry.safeLocationPrefix?.trim() ?? "";
  return safePrefix.length > 0 ? `${safePrefix} ${token} path` : `${token} path`;
}

function toSafeRelPath(relPath: string): string {
  const parts = relPath.split(/[/\\]+/).filter((p) => p.length > 0 && p !== "." && p !== "..");
  return parts.length > 0 ? parts.join("/") : "__unnamed__";
}

/**
 * Isolates gitleaks control files at root or any subdirectory so untrusted content
 * cannot inject .gitleaksignore, .gitleaks.toml, or gitleaks.toml into gitleaks dir.
 */
export function isGitleaksControlRelPath(safeRel: string): boolean {
  const base = safeRel.split("/").at(-1)?.toLowerCase() ?? "";
  return GITLEAKS_CONTROL_BASENAMES.has(base);
}

function hasPathConflict(existing: ReadonlySet<string>, candidate: string): boolean {
  if (existing.has(candidate)) return true;
  for (const p of existing) {
    if (candidate.startsWith(`${p}/`) || p.startsWith(`${candidate}/`)) return true;
  }
  return false;
}

function appendGroupedLines(
  existing: MaterializedFile,
  incoming: readonly ScanSourceLine[],
): void {
  if (incoming.length === 0) return;
  if (existing.lines.length > 0) {
    for (let k = 0; k < BLOCK_SEPARATOR_LINES; k += 1) {
      existing.lines.push({ location: "unknown", text: "" });
    }
  }
  existing.lines.push(...incoming);
}

function addOrMergeByRel(
  map: Map<string, MaterializedFile>,
  safeRel: string,
  safePathLocation: string,
  lines: readonly ScanSourceLine[],
): void {
  const existing = map.get(safeRel);
  if (existing === undefined) {
    map.set(safeRel, { safeRel, safePathLocation, lines: [...lines] });
  } else {
    appendGroupedLines(existing, lines);
  }
}

/**
 * Materializes virtual files for gitleaks dir:
 * 1) Every file with content is always written to a neutral __orca_content__/c-*.txt path
 *    so gitleaks built-in global [allowlist] paths (.bin, .png, .pdf, lockfiles, etc.)
 *    never skip scanning file contents.
 * 2) Non-control files with relPath are also written at their safe relative path so
 *    path-based rules (e.g. pkcs12-file, nuget-config-password, custom path rules) still apply.
 * 3) Every relPath itself is scanned as text lines with path-separator/dot/underscore splitting.
 */
export function groupMaterializedFiles(
  files: readonly ScanVirtualFile[],
): MaterializeResult {
  const groupedByRel = new Map<string, MaterializedFile>();
  const neutralFiles: MaterializedFile[] = [];
  const pathMetaLines: ScanSourceLine[] = [];
  const relPathTokens = new Map<string, string>();

  for (const entry of files) {
    const safePathLocation =
      entry.relPath !== undefined
        ? buildSafePathLocation(entry, entry.relPath)
        : entry.safeLocationPrefix ?? entry.locationPrefix;
    if (entry.relPath !== undefined) {
      relPathTokens.set(entry.relPath, formatPathToken(entry.relPath));
      pathMetaLines.push({ location: safePathLocation, text: entry.relPath, isPath: true });
    }
    if (entry.lines.length > 0) {
      neutralFiles.push({
        safeRel: `__orca_content__/c-${String(neutralFiles.length)}.txt`,
        safePathLocation,
        lines: [...entry.lines],
      });
    }
    const rawSafeRel = entry.relPath !== undefined ? toSafeRelPath(entry.relPath) : null;
    if (rawSafeRel !== null && !isGitleaksControlRelPath(rawSafeRel)) {
      addOrMergeByRel(groupedByRel, rawSafeRel, safePathLocation, entry.lines);
    }
  }

  if (pathMetaLines.length > 0) {
    neutralFiles.push({
      safeRel: `__orca_meta__/paths-${String(neutralFiles.length)}.txt`,
      safePathLocation: "paths",
      lines: pathMetaLines,
    });
  }
  return { files: [...neutralFiles, ...groupedByRel.values()], relPathTokens };
}

export function partitionIntoBatches(allFiles: readonly MaterializedFile[]): readonly ScanBatch[] {
  const batches: ScanBatch[] = [];
  for (const file of allFiles) {
    let targetBatch = batches.find((b) => !hasPathConflict(b.usedPaths, file.safeRel));
    if (targetBatch === undefined) {
      targetBatch = { usedPaths: new Set<string>(), items: [] };
      batches.push(targetBatch);
    }
    targetBatch.usedPaths.add(file.safeRel);
    targetBatch.items.push(file);
  }
  return batches;
}

function resolveFindingLocation(
  finding: GitleaksFinding,
  mapped: MappedFileMeta | undefined,
): { readonly location: string; readonly isPathMatch: boolean } {
  if (mapped === undefined) {
    return { location: "unknown", isPathMatch: false };
  }
  if (finding.StartLine !== undefined && finding.StartLine > 0) {
    const meta = mapped.locateMeta(finding.StartLine);
    return { location: meta.location, isPathMatch: meta.isPath };
  }
  return { location: mapped.safePathLocation, isPathMatch: true };
}

function toLeakFinding(
  category: LeakCategory,
  finding: GitleaksFinding,
  fileMap: ReadonlyMap<string, MappedFileMeta>,
): LeakFinding {
  const trimmedDesc = finding.Description?.trim() ?? "";
  const normFile = finding.File !== undefined ? finding.File.replace(/^\.\//, "") : undefined;
  const mapped = normFile !== undefined ? fileMap.get(normFile) : undefined;
  const resolved = resolveFindingLocation(finding, mapped);
  return {
    category,
    ruleId: finding.RuleID,
    ...(trimmedDesc.length > 0 ? { description: trimmedDesc } : {}),
    location: resolved.location,
    isPathMatch: resolved.isPathMatch,
  };
}

export function collectBatchResults(
  results: ReadonlyArray<{ readonly category: LeakCategory; readonly outcome: GitleaksScanOutcome }>,
  fileMap: ReadonlyMap<string, MappedFileMeta>,
  findings: LeakFinding[],
): LeakScanResult | null {
  for (const { category, outcome } of results) {
    if (outcome.kind === "clean") continue;
    if (outcome.kind === "missing_binary") return { kind: "missing_binary" };
    if (outcome.kind === "error") {
      return { kind: "error", category, message: outcome.message };
    }
    for (const rawFinding of outcome.findings) {
      findings.push(toLeakFinding(category, rawFinding, fileMap));
    }
  }
  return null;
}

/**
 * Unconditionally redacts every known relPath from all finding locations (even when
 * the path itself did not trigger a rule) and deduplicates identical findings.
 */
export function finalizeRedactedFindings(
  findings: readonly LeakFinding[],
  relPathTokens: ReadonlyMap<string, string>,
): readonly LeakFinding[] {
  const entries = [...relPathTokens.entries()].sort((a, b) => b[0].length - a[0].length);
  const seen = new Set<string>();
  const out: LeakFinding[] = [];
  for (const item of findings) {
    let location = item.location;
    for (const [relPath, token] of entries) {
      if (relPath.length > 0 && location.includes(relPath)) {
        location = location.replaceAll(relPath, token);
      }
    }
    const nextItem = location === item.location ? item : { ...item, location };
    const key = `${nextItem.category}\0${nextItem.ruleId}\0${nextItem.description ?? ""}\0${nextItem.location}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(nextItem);
    }
  }
  return out;
}
