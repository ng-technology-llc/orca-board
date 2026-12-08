import type { EnvRecord } from "../git/argv.ts";

export interface ParsedGhRepoRef {
  readonly host: string;
  readonly owner: string;
  readonly repo: string;
  readonly canonical: string;
}

export type GhRepoCheckResult =
  | { readonly ok: true; readonly targetRepo?: ParsedGhRepoRef }
  | {
      readonly ok: false;
      readonly code: "invalid_target_repo" | "conflicting_target_repo" | "repo_mismatch";
      readonly detail: string;
      readonly expected?: string;
      readonly actual?: string;
    };

const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/iu;
const OWNER_RE = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/iu;
const REPO_RE = /^[a-z0-9._-]+$/iu;

function buildNormalizedRepoRef(
  rawHost: string,
  rawOwner: string,
  rawRepo: string,
): ParsedGhRepoRef | null {
  const host = rawHost.toLowerCase();
  const owner = rawOwner.toLowerCase();
  const repoWithoutGit = rawRepo.toLowerCase().endsWith(".git")
    ? rawRepo.slice(0, -4).toLowerCase()
    : rawRepo.toLowerCase();
  if (
    !HOST_RE.test(host) ||
    !OWNER_RE.test(owner) ||
    repoWithoutGit.length === 0 ||
    !REPO_RE.test(repoWithoutGit) ||
    repoWithoutGit === "." ||
    repoWithoutGit === ".."
  ) {
    return null;
  }
  return {
    host,
    owner,
    repo: repoWithoutGit,
    canonical: `${host}/${owner}/${repoWithoutGit}`,
  };
}

function parseUrlStyleRepoRef(trimmed: string): ParsedGhRepoRef | null {
  const scpMatch = /^(?:[^@/\s]+@)?([a-z0-9.-]+):([^/\s]+)\/([^/\s]+)$/iu.exec(trimmed);
  if (scpMatch !== null) {
    return buildNormalizedRepoRef(scpMatch[1] ?? "", scpMatch[2] ?? "", scpMatch[3] ?? "");
  }
  const schemeMatch = /^(?:https?|ssh):\/\/(?:[^@/\s]+@)?([a-z0-9.-]+(?::\d{1,5})?)\/([^/\s]+)\/([^/\s]+?)\/?$/iu.exec(
    trimmed,
  );
  if (schemeMatch !== null) {
    return buildNormalizedRepoRef(schemeMatch[1] ?? "", schemeMatch[2] ?? "", schemeMatch[3] ?? "");
  }
  return null;
}

/**
 * Parses a GitHub CLI repository specifier (`OWNER/REPO`, `HOST/OWNER/REPO`,
 * HTTPS URL, or SSH URL) into a normalized canonical form.
 */
export function parseGhRepoRef(raw: string): ParsedGhRepoRef | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || /[\s?#]/u.test(trimmed)) return null;

  if (trimmed.includes("://") || /^[^/]+:/u.test(trimmed)) {
    return parseUrlStyleRepoRef(trimmed);
  }
  const parts = trimmed.split("/");
  if (parts.length === 2) {
    return buildNormalizedRepoRef("github.com", parts[0] ?? "", parts[1] ?? "");
  }
  if (parts.length === 3) {
    const host = parts[0] ?? "";
    if (!host.includes(".") && host.toLowerCase() !== "localhost") return null;
    return buildNormalizedRepoRef(host, parts[1] ?? "", parts[2] ?? "");
  }
  return null;
}

function collectCandidateRepos(rawRepos: readonly string[], env?: EnvRecord): readonly string[] {
  if (rawRepos.length > 0) return rawRepos;
  const envRepo = env?.["GH_REPO"]?.trim();
  if (envRepo !== undefined && envRepo.length > 0) return [envRepo];
  return [];
}

/**
 * Validates all extracted `-R`/`--repo` values (or `GH_REPO`) and compares
 * against an optional bound project repository.
 */
export function verifyGhTargetRepo(params: {
  readonly rawRepos: readonly string[];
  readonly env?: EnvRecord;
  readonly boundRepo?: string;
}): GhRepoCheckResult {
  const candidates = collectCandidateRepos(params.rawRepos, params.env);
  let targetRepo: ParsedGhRepoRef | undefined;

  for (const raw of candidates) {
    const parsed = parseGhRepoRef(raw);
    if (parsed === null) {
      return { ok: false, code: "invalid_target_repo", detail: raw };
    }
    if (targetRepo !== undefined && targetRepo.canonical !== parsed.canonical) {
      return {
        ok: false,
        code: "conflicting_target_repo",
        detail: `${targetRepo.canonical} vs ${parsed.canonical}`,
        expected: targetRepo.canonical,
        actual: parsed.canonical,
      };
    }
    targetRepo = parsed;
  }

  if (params.boundRepo !== undefined) {
    const bound = parseGhRepoRef(params.boundRepo);
    if (bound === null) {
      return { ok: false, code: "invalid_target_repo", detail: params.boundRepo };
    }
    if (targetRepo !== undefined && targetRepo.canonical !== bound.canonical) {
      return {
        ok: false,
        code: "repo_mismatch",
        detail: `${targetRepo.canonical} !== ${bound.canonical}`,
        expected: bound.canonical,
        actual: targetRepo.canonical,
      };
    }
  }
  return { ok: true, ...(targetRepo !== undefined ? { targetRepo } : {}) };
}
