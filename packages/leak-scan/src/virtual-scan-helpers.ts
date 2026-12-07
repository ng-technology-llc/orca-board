import { createHash } from "node:crypto";
import { BLOCK_SEPARATOR_LINES, type ScanPayloadLocation } from "./payload.ts";
import type {
  GitleaksFinding,
  GitleaksScanOutcome,
  LeakCategory,
  LeakFinding,
  LeakScanResult,
  ScanSourceLine,
  ScanVirtualFile,
} from "./types.ts";

export interface MaterializedFile {
  readonly safeRel: string;
  readonly originalRelPath?: string;
  readonly safePathLocation: string;
  readonly locationPrefix: string;
  readonly lines: ScanSourceLine[];
}

export interface ScanBatch {
  readonly usedPaths: Set<string>;
  readonly items: MaterializedFile[];
}

export interface MappedFileMeta {
  readonly originalRelPath?: string;
  readonly safePathLocation: string;
  readonly locateMeta: (line: number | undefined) => ScanPayloadLocation;
}

export interface PathMatchTracker {
  readonly pathTokenBySafeLocation: Map<string, { readonly relPath: string; readonly token: string }>;
  readonly hitRelPaths: Map<string, string>;
}

function shortPathHash(relPath: string): string {
  return createHash("sha256").update(relPath, "utf8").digest("hex").slice(0, 12);
}

function formatRedactedPathToken(relPath: string): string {
  return `[redacted-path:${shortPathHash(relPath)}]`;
}

function buildSafePathLocation(entry: ScanVirtualFile, relPath: string): string {
  const token = formatRedactedPathToken(relPath);
  const safePrefix = entry.safeLocationPrefix?.trim() ?? "";
  return safePrefix.length > 0 ? `${safePrefix} ${token}` : `file path ${token}`;
}

function toSafeRelPath(relPath: string): string {
  const parts = relPath.split(/[/\\]+/).filter((p) => p.length > 0 && p !== "." && p !== "..");
  return parts.length > 0 ? parts.join("/") : "__unnamed__";
}

function isGitleaksControlRelPath(safeRel: string): boolean {
  const base = safeRel.split("/").at(-1);
  return safeRel === ".gitleaksignore" || safeRel === ".gitleaks.toml" || base === ".gitleaksignore";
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

function registerMaterializedEntry(
  entry: ScanVirtualFile,
  groupedByRel: Map<string, MaterializedFile>,
  metaFiles: MaterializedFile[],
  pathMetaLines: ScanSourceLine[],
  tracker: PathMatchTracker,
): void {
  const safePathLocation =
    entry.relPath !== undefined
      ? buildSafePathLocation(entry, entry.relPath)
      : entry.safeLocationPrefix ?? entry.locationPrefix;
  if (entry.relPath !== undefined) {
    const token = formatRedactedPathToken(entry.relPath);
    tracker.pathTokenBySafeLocation.set(safePathLocation, { relPath: entry.relPath, token });
    pathMetaLines.push({ location: safePathLocation, text: entry.relPath, isPath: true });
  }
  const rawSafeRel = entry.relPath !== undefined ? toSafeRelPath(entry.relPath) : null;
  if (rawSafeRel === null || isGitleaksControlRelPath(rawSafeRel)) {
    metaFiles.push({
      safeRel: `__orca_meta__/m-${String(metaFiles.length)}.txt`,
      ...(entry.relPath !== undefined ? { originalRelPath: entry.relPath } : {}),
      safePathLocation,
      locationPrefix: entry.locationPrefix,
      lines: [...entry.lines],
    });
    return;
  }
  const existing = groupedByRel.get(rawSafeRel);
  if (existing === undefined) {
    groupedByRel.set(rawSafeRel, {
      safeRel: rawSafeRel,
      ...(entry.relPath !== undefined ? { originalRelPath: entry.relPath } : {}),
      safePathLocation,
      locationPrefix: entry.locationPrefix,
      lines: [...entry.lines],
    });
  } else {
    appendGroupedLines(existing, entry.lines);
  }
}

export function groupMaterializedFiles(
  files: readonly ScanVirtualFile[],
  tracker: PathMatchTracker,
): readonly MaterializedFile[] {
  const groupedByRel = new Map<string, MaterializedFile>();
  const metaFiles: MaterializedFile[] = [];
  const pathMetaLines: ScanSourceLine[] = [];

  for (const entry of files) {
    registerMaterializedEntry(entry, groupedByRel, metaFiles, pathMetaLines, tracker);
  }
  if (pathMetaLines.length > 0) {
    metaFiles.push({
      safeRel: `__orca_meta__/paths-${String(metaFiles.length)}.txt`,
      safePathLocation: "file paths",
      locationPrefix: "file paths",
      lines: pathMetaLines,
    });
  }
  return [...groupedByRel.values(), ...metaFiles];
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
  tracker: PathMatchTracker,
): { readonly location: string; readonly isPathMatch: boolean } {
  if (mapped === undefined) {
    return { location: "unknown", isPathMatch: false };
  }
  if (finding.StartLine !== undefined && finding.StartLine > 0) {
    const meta = mapped.locateMeta(finding.StartLine);
    if (meta.isPath) {
      const hitPath = tracker.pathTokenBySafeLocation.get(meta.location);
      if (hitPath !== undefined) {
        tracker.hitRelPaths.set(hitPath.relPath, hitPath.token);
      }
    }
    return { location: meta.location, isPathMatch: meta.isPath };
  }
  if (mapped.originalRelPath !== undefined) {
    tracker.hitRelPaths.set(
      mapped.originalRelPath,
      formatRedactedPathToken(mapped.originalRelPath),
    );
  }
  return { location: mapped.safePathLocation, isPathMatch: true };
}

function toLeakFinding(
  category: LeakCategory,
  finding: GitleaksFinding,
  fileMap: ReadonlyMap<string, MappedFileMeta>,
  tracker: PathMatchTracker,
): LeakFinding {
  const trimmedDesc = finding.Description?.trim() ?? "";
  const normFile = finding.File !== undefined ? finding.File.replace(/^\.\//, "") : undefined;
  const mapped = normFile !== undefined ? fileMap.get(normFile) : undefined;
  const resolved = resolveFindingLocation(finding, mapped, tracker);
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
  tracker: PathMatchTracker,
  findings: LeakFinding[],
): LeakScanResult | null {
  for (const { category, outcome } of results) {
    if (outcome.kind === "clean") continue;
    if (outcome.kind === "missing_binary") return { kind: "missing_binary" };
    if (outcome.kind === "error") {
      return { kind: "error", category, message: outcome.message };
    }
    for (const rawFinding of outcome.findings) {
      findings.push(toLeakFinding(category, rawFinding, fileMap, tracker));
    }
  }
  return null;
}

export function finalizeRedactedFindings(
  findings: readonly LeakFinding[],
  hitRelPaths: ReadonlyMap<string, string>,
): readonly LeakFinding[] {
  const entries = [...hitRelPaths.entries()].sort((a, b) => b[0].length - a[0].length);
  const seen = new Set<string>();
  const out: LeakFinding[] = [];
  for (const item of findings) {
    let location = item.location;
    for (const [relPath, token] of entries) {
      if (location.includes(relPath)) {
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
