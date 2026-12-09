import { isProtectedPath } from "@orca-board/leak-scan";

type SealPreflightRejectCode = "too_many_files" | "protected_path";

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
  const allPaths = [...input.testPaths, ...input.allowedPaths];
  for (const rawPath of allPaths) {
    const normalized = normalizeRepoPath(rawPath);
    if (normalized === null || isProtectedPath(normalized)) {
      return {
        ok: false,
        code: "protected_path",
        detail: `Path "${rawPath}" is invalid or protected`,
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
