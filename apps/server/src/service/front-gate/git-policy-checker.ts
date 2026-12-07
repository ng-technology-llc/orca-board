import {
  DEFAULT_MAX_BINARY_FILE_BYTES,
  type FrontGateFinding,
  type GitBranchName,
} from "@orca-board/contract";
import type { BareCommitInspection } from "../../adapters/front-gate/outbound-types.ts";

export interface GitPolicyOptions {
  readonly protectedBranches: readonly string[];
  readonly allowedGitAuthorEmail?: string;
  readonly maxBinaryFileBytes?: number;
}

const GITHUB_NOREPLY_EMAIL_RE =
  /^(?:[1-9]\d*\+)?[A-Za-z0-9-]+@users\.noreply\.github\.com$/iu;

const PROTECTED_CONFIG_BASENAMES: ReadonlySet<string> = new Set([
  ".gitleaks.toml",
  ".gitleaksignore",
  ".npmrc",
  ".gitignore",
  ".gitattributes",
  ".eslintignore",
  ".prettierignore",
  "package.json",
  "pnpm-workspace.yaml",
]);

function getPathBasename(relPath: string): string {
  const idx = relPath.lastIndexOf("/");
  return idx === -1 ? relPath : relPath.slice(idx + 1);
}

/**
 * Checks whether a repository relative path touches CI workflows or check
 * configuration files that require explicit owner approval before push (ADR 0018).
 */
function isProtectedWorkflowOrCheckPath(relPath: string): boolean {
  const norm = relPath.replace(/^\/+/u, "");
  if (
    norm.startsWith(".github/") ||
    norm.startsWith(".githooks/") ||
    norm.startsWith("tools/")
  ) {
    return true;
  }
  const base = getPathBasename(norm);
  if (PROTECTED_CONFIG_BASENAMES.has(base)) return true;
  if (/^eslint\.config\.[^/]+$/u.test(base) || /^\.eslintrc(?:\.[^/]+)?$/u.test(base)) {
    return true;
  }
  if (/^tsconfig[^/]*\.json$/u.test(base)) return true;
  if (/^vitest\.config\.[^/]+$/u.test(base)) return true;
  if (/^\.dependency-cruiser\.[^/]+$/u.test(base)) return true;
  return false;
}

function isAllowedAuthorEmail(
  email: string,
  exactAllowedEmail: string | undefined,
): boolean {
  const trimmed = email.trim();
  if (!GITHUB_NOREPLY_EMAIL_RE.test(trimmed)) return false;
  if (exactAllowedEmail !== undefined && exactAllowedEmail.trim().length > 0) {
    return trimmed.toLowerCase() === exactAllowedEmail.trim().toLowerCase();
  }
  return true;
}

function evaluateCommitFiles(
  commit: BareCommitInspection,
  maxBinaryBytes: number,
  out: FrontGateFinding[],
): void {
  const shortSha = commit.sha.slice(0, 7);
  for (const file of commit.changedFiles) {
    const loc = `commit:${shortSha}:${file.path}`;
    if (file.mode === "160000" || file.path === ".gitmodules" || file.path.endsWith("/.gitmodules")) {
      out.push({ category: "git_disallowed_submodule", location: loc, allowable: false });
    }
    if (file.isLfsPointer) {
      out.push({ category: "git_disallowed_lfs", location: loc, allowable: false });
    }
    if (file.isBinary && file.sizeBytes > maxBinaryBytes) {
      out.push({ category: "git_large_binary", location: loc, allowable: false });
    }
    if (isProtectedWorkflowOrCheckPath(file.path)) {
      out.push({ category: "protected_workflow_or_check_config", location: loc, allowable: true });
    }
  }
}

export function evaluateGitPushPolicy(
  branch: GitBranchName,
  commits: readonly BareCommitInspection[],
  options: GitPolicyOptions,
): readonly FrontGateFinding[] {
  const findings: FrontGateFinding[] = [];
  const protectedSet = new Set(options.protectedBranches.map((b) => b.trim()));
  if (protectedSet.has(branch)) {
    findings.push({
      category: "git_protected_branch",
      location: `refs/heads/${branch}`,
      allowable: false,
    });
  }

  const maxBinaryBytes = options.maxBinaryFileBytes ?? DEFAULT_MAX_BINARY_FILE_BYTES;
  for (const commit of commits) {
    const shortSha = commit.sha.slice(0, 7);
    if (!isAllowedAuthorEmail(commit.authorEmail, options.allowedGitAuthorEmail)) {
      findings.push({
        category: "git_invalid_author",
        location: `commit:${shortSha}:author`,
        allowable: false,
      });
    }
    if (!isAllowedAuthorEmail(commit.committerEmail, options.allowedGitAuthorEmail)) {
      findings.push({
        category: "git_invalid_author",
        location: `commit:${shortSha}:committer`,
        allowable: false,
      });
    }
    evaluateCommitFiles(commit, maxBinaryBytes, findings);
  }
  return findings;
}
