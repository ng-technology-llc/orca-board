import { isProtectedPath } from "@orca-board/leak-scan";

type SealPreflightRejectCode = "too_many_files" | "protected_path" | "not_a_test_file";

const EXCLUDED_TEST_PATH_RE = /(?:^|\/)(?:node_modules|dist|\.git|coverage)\//u;
const INCLUDED_TEST_PATH_RE =
  /^(?:(?:apps|packages)\/.+\.test\.tsx?|tools\/.+\.test\.ts)$/u;

export function isAllowedAcceptanceTestPath(normalizedPath: string): boolean {
  if (EXCLUDED_TEST_PATH_RE.test(normalizedPath)) return false;
  return INCLUDED_TEST_PATH_RE.test(normalizedPath);
}

export interface SealPreflightInput {
  readonly testPaths: readonly string[];
  readonly allowedPaths: readonly string[];
  readonly maxFiles: number;
}

export type SealPreflightResult =
  | { readonly ok: true; readonly mergedPaths: readonly string[] }
  | {
      readonly ok: false;
      readonly code: SealPreflightRejectCode;
      readonly detail: string;
    };

export function normalizeRepoPath(rawPath: string): string | null {
  const unified = rawPath.replace(/\\/gu, "/").replace(/\/+/gu, "/");
  const withoutDotSlash = unified.replace(/^(?:\.\/)+/u, "");
  if (withoutDotSlash.length === 0 || withoutDotSlash.startsWith("/")) {
    return null;
  }
  const trimmed = withoutDotSlash.endsWith("/")
    ? withoutDotSlash.slice(0, -1)
    : withoutDotSlash;
  if (trimmed.length === 0) {
    return null;
  }
  const segments = trimmed.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    return null;
  }
  return trimmed;
}

export function preflightSealedTests(
  input: SealPreflightInput,
): SealPreflightResult {
  const merged = new Set<string>();
  for (const rawTestPath of input.testPaths) {
    const normalized = normalizeRepoPath(rawTestPath);
    if (normalized === null || isProtectedPath(normalized)) {
      return {
        ok: false,
        code: "protected_path",
        detail: `Path "${rawTestPath}" is invalid or protected`,
      };
    }
    if (!isAllowedAcceptanceTestPath(normalized)) {
      return {
        ok: false,
        code: "not_a_test_file",
        detail: `Path "${rawTestPath}" does not match test runner include rules`,
      };
    }
    merged.add(normalized);
  }
  for (const rawAllowedPath of input.allowedPaths) {
    const normalized = normalizeRepoPath(rawAllowedPath);
    if (normalized === null || isProtectedPath(normalized)) {
      return {
        ok: false,
        code: "protected_path",
        detail: `Path "${rawAllowedPath}" is invalid or protected`,
      };
    }
    merged.add(normalized);
  }
  if (!Number.isSafeInteger(input.maxFiles) || input.maxFiles < 1 || merged.size > input.maxFiles) {
    return {
      ok: false,
      code: "too_many_files",
      detail: `Merged path count ${String(merged.size)} exceeds valid maxFiles ${String(input.maxFiles)}`,
    };
  }
  return { ok: true, mergedPaths: [...merged] };
}
