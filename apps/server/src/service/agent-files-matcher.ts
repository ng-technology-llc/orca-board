import type { AgentFileEntry } from "@orca-board/contract";

export interface IndexedRepoFile {
  readonly path: string;
  readonly lowerPath: string;
  readonly lowerFileName: string;
  readonly isHidden: boolean;
  readonly depth: number;
}

export interface MatchRepoFilesResult {
  readonly files: readonly AgentFileEntry[];
  readonly truncated: boolean;
}

function compareCodeUnit(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function countPathDepth(filePath: string): number {
  let depth = 0;
  for (let i = 0; i < filePath.length; i += 1) {
    if (filePath.charCodeAt(i) === 47) depth += 1;
  }
  return depth;
}

function isHiddenPath(filePath: string): boolean {
  return filePath.startsWith(".") || filePath.includes("/.");
}

function compareEmptyQueryOrder(left: IndexedRepoFile, right: IndexedRepoFile): number {
  if (left.isHidden !== right.isHidden) return left.isHidden ? 1 : -1;
  if (left.depth !== right.depth) return left.depth - right.depth;
  if (left.path.length !== right.path.length) return left.path.length - right.path.length;
  return compareCodeUnit(left.path, right.path);
}

function compareWithinTier(left: IndexedRepoFile, right: IndexedRepoFile): number {
  if (left.path.length !== right.path.length) return left.path.length - right.path.length;
  return compareCodeUnit(left.path, right.path);
}

/**
 * Builds a pre-indexed file list sorted in empty-query order:
 * non-hidden paths before dot-paths, shallower paths first, shorter paths first,
 * then ascending code-unit order.
 */
export function indexRepoFiles(paths: readonly string[]): readonly IndexedRepoFile[] {
  const indexed: IndexedRepoFile[] = paths.map((filePath) => {
    const slashIdx = filePath.lastIndexOf("/");
    const fileName = slashIdx === -1 ? filePath : filePath.slice(slashIdx + 1);
    return {
      path: filePath,
      lowerPath: filePath.toLowerCase(),
      lowerFileName: fileName.toLowerCase(),
      isHidden: isHiddenPath(filePath),
      depth: countPathDepth(filePath),
    };
  });
  indexed.sort(compareEmptyQueryOrder);
  return indexed;
}

function isOrderedSubsequence(needleCodePoints: readonly string[], haystack: string): boolean {
  let searchFrom = 0;
  for (const cp of needleCodePoints) {
    const found = haystack.indexOf(cp, searchFrom);
    if (found === -1) return false;
    searchFrom = found + cp.length;
  }
  return true;
}

type MatchTier = 0 | 1 | 2 | 3 | -1;

function classifyMatchTier(
  item: IndexedRepoFile,
  needle: string,
  needleCodePoints: readonly string[],
): MatchTier {
  if (item.lowerFileName.startsWith(needle)) return 0;
  if (item.lowerFileName.includes(needle)) return 1;
  if (item.lowerPath.includes(needle)) return 2;
  if (isOrderedSubsequence(needleCodePoints, item.lowerPath)) return 3;
  return -1;
}

/**
 * Case-insensitive fuzzy match ranked into 4 tiers:
 * 0: filename prefix match
 * 1: contiguous match inside filename
 * 2: contiguous match anywhere in path
 * 3: ordered subsequence match anywhere in path
 * Within each tier, shorter paths come first, with ascending code-unit tie-breaking.
 */
export function matchIndexedRepoFiles(
  indexedFiles: readonly IndexedRepoFile[],
  rawQuery: string | undefined,
  limit: number,
): MatchRepoFilesResult {
  const needle = (rawQuery ?? "").trim().toLowerCase();
  if (needle.length === 0) {
    return {
      files: indexedFiles.slice(0, limit).map((item) => ({ path: item.path })),
      truncated: indexedFiles.length > limit,
    };
  }

  const needleCodePoints = Array.from(needle);
  const buckets: [IndexedRepoFile[], IndexedRepoFile[], IndexedRepoFile[], IndexedRepoFile[]] = [
    [],
    [],
    [],
    [],
  ];
  let totalMatched = 0;

  for (const item of indexedFiles) {
    const tier = classifyMatchTier(item, needle, needleCodePoints);
    if (tier === -1) continue;
    buckets[tier].push(item);
    totalMatched += 1;
  }

  const selected: AgentFileEntry[] = [];
  for (const bucket of buckets) {
    if (bucket.length === 0) continue;
    if (selected.length >= limit) break;
    bucket.sort(compareWithinTier);
    const remaining = limit - selected.length;
    const takeCount = Math.min(remaining, bucket.length);
    for (let i = 0; i < takeCount; i += 1) {
      const entry = bucket[i];
      if (entry !== undefined) selected.push({ path: entry.path });
    }
  }

  return {
    files: selected,
    truncated: totalMatched > limit,
  };
}
