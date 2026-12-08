const CRITICAL_PATH_PATTERNS: readonly { readonly category: string; readonly regex: RegExp }[] = [
  { category: "adr", regex: /^docs\/adr\//u },
  { category: "contract", regex: /^packages\/contract\//u },
  { category: "data_schema", regex: /(?:^|\/)sqlite-(?:migrations|.*-schema)[^/]*\.ts$/u },
  { category: "ci_config", regex: /^\.github\//u },
  { category: "outbound_front_gate", regex: /(?:^|\/)(?:front-gate\/|packages\/leak-scan\/|tools\/guard\/)/u },
  { category: "protected_tool_or_config", regex: /^(?:tools\/|\.githooks\/|\.gitleaks|eslint\.config\.|tsconfig|vitest\.config\.|package\.json$|pnpm-workspace\.yaml$|\.dependency-cruiser\.)/u },
];

export interface FastTrackBoundsResult {
  readonly eligible: boolean;
  readonly violations: readonly string[];
}

export function normalizeRepoPath(rawPath: string): string {
  return rawPath.trim().replaceAll("\\", "/").replace(/^\.\//u, "").replace(/\/+/gu, "/");
}

function isUnsafePath(normalized: string): boolean {
  if (normalized.length === 0 || normalized.startsWith("/")) return true;
  return normalized.split("/").some((seg) => seg === "..");
}

function escapeRegexLiteral(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function globToRegExp(pattern: string): RegExp {
  const norm = normalizeRepoPath(pattern);
  let out = "^";
  for (let i = 0; i < norm.length; i += 1) {
    const ch = norm[i] ?? "";
    const next = norm[i + 1];
    if (ch === "*" && next === "*") {
      if (norm[i + 2] === "/") {
        out += "(?:.*/)?";
        i += 2;
      } else {
        out += ".*";
        i += 1;
      }
      continue;
    }
    if (ch === "*") {
      out += "[^/]*";
      continue;
    }
    if (ch === "?") {
      out += "[^/]";
      continue;
    }
    out += escapeRegexLiteral(ch);
  }
  return new RegExp(`${out}$`, "u");
}

export function pathMatchesScopePattern(filePath: string, pattern: string): boolean {
  const normPath = normalizeRepoPath(filePath);
  const normPattern = normalizeRepoPath(pattern);
  if (isUnsafePath(normPath) || isUnsafePath(normPattern)) return false;
  if (normPattern.endsWith("/")) {
    return normPath.startsWith(normPattern);
  }
  return globToRegExp(normPattern).test(normPath);
}

export function arePathsWithinScope(
  changedPaths: readonly string[],
  allowedPaths: readonly string[],
): { readonly withinScope: boolean; readonly outOfScopePaths: readonly string[] } {
  if (changedPaths.length === 0 || allowedPaths.length === 0) {
    return { withinScope: false, outOfScopePaths: [...changedPaths] };
  }
  const outOfScope: string[] = [];
  for (const raw of changedPaths) {
    const norm = normalizeRepoPath(raw);
    if (isUnsafePath(norm) || !allowedPaths.some((pat) => pathMatchesScopePattern(norm, pat))) {
      outOfScope.push(raw);
    }
  }
  return { withinScope: outOfScope.length === 0, outOfScopePaths: outOfScope };
}

export function detectCriticalPathCategory(filePath: string): string | null {
  const norm = normalizeRepoPath(filePath);
  if (isUnsafePath(norm)) return "unsafe_path";
  for (const rule of CRITICAL_PATH_PATTERNS) {
    if (rule.regex.test(norm)) return rule.category;
  }
  return null;
}

export function evaluateFastTrackBounds(params: {
  readonly paths: readonly string[];
  readonly maxFiles: number;
  readonly allowedPaths?: readonly string[];
}): FastTrackBoundsResult {
  const violations: string[] = [];
  const uniquePaths = [...new Set(params.paths.map(normalizeRepoPath))];
  if (uniquePaths.length === 0) {
    violations.push("fast_track_empty_paths");
  }
  if (uniquePaths.length > params.maxFiles) {
    violations.push(`fast_track_file_count_exceeded:${String(uniquePaths.length)}>${String(params.maxFiles)}`);
  }
  for (const p of uniquePaths) {
    const critical = detectCriticalPathCategory(p);
    if (critical !== null) {
      violations.push(`fast_track_critical_path:${critical}:${p}`);
    }
  }
  if (params.allowedPaths !== undefined) {
    const scopeCheck = arePathsWithinScope(uniquePaths, params.allowedPaths);
    if (!scopeCheck.withinScope) {
      for (const p of scopeCheck.outOfScopePaths) {
        violations.push(`fast_track_out_of_scope:${p}`);
      }
    }
  }
  return { eligible: violations.length === 0, violations };
}

function patternStaticPrefix(pattern: string): string {
  const norm = normalizeRepoPath(pattern);
  const wildcardIdx = norm.search(/[*?]/u);
  if (wildcardIdx < 0) return norm;
  const prefix = norm.slice(0, wildcardIdx);
  const slashIdx = prefix.lastIndexOf("/");
  return slashIdx >= 0 ? prefix.slice(0, slashIdx + 1) : "";
}

function singlePatternsOverlap(a: string, b: string): boolean {
  const normA = normalizeRepoPath(a);
  const normB = normalizeRepoPath(b);
  if (normA === normB) return true;
  if (pathMatchesScopePattern(normA, normB) || pathMatchesScopePattern(normB, normA)) return true;
  const hasWildA = /[*?]/u.test(normA);
  const hasWildB = /[*?]/u.test(normB);
  if (!hasWildA && !hasWildB) return false;
  const preA = patternStaticPrefix(normA);
  const preB = patternStaticPrefix(normB);
  return preA.length === 0 || preB.length === 0 || preA.startsWith(preB) || preB.startsWith(preA);
}

/**
 * Conservative scope-overlap predicate for work-group scope locking (ADR 0009):
 * returns true whenever two allowedPaths sets could touch the same repository file.
 */
export function doScopesOverlap(
  pathsA: readonly string[],
  pathsB: readonly string[],
): boolean {
  for (const a of pathsA) {
    for (const b of pathsB) {
      if (singlePatternsOverlap(a, b)) return true;
    }
  }
  return false;
}
