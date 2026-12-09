import {
  DEFAULT_MAX_BINARY_FILE_BYTES,
  DEFAULT_MAX_PUSH_COMMITS,
  DEFAULT_MAX_SINGLE_FILE_BYTES,
  DEFAULT_MAX_TOTAL_DIFF_BYTES,
  type FrontGateFinding,
  type GitBranchName,
} from "@orca-board/contract";
import { formatPathToken, isProtectedPath } from "@orca-board/leak-scan";
import type { BareCommitInspection } from "../../adapters/front-gate/outbound-types.ts";

export interface GitPolicyOptions {
  readonly protectedBranches: readonly string[];
  readonly remoteDefaultBranch?: string | null;
  readonly allowedGitAuthorEmail?: string;
  readonly maxBinaryFileBytes?: number;
  readonly maxSingleFileBytes?: number;
  readonly maxTotalDiffBytes?: number;
  readonly maxPushCommits?: number;
}

// Must include numeric GitHub user id prefix (<id>+<login>@users.noreply.github.com).
const GITHUB_NOREPLY_EMAIL_RE =
  /^[1-9]\d*\+[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?@users\.noreply\.github\.com$/iu;

/**
 * Enforces owner's exact GitHub noreply email (requiring `<id>+` prefix).
 * Fails closed when `exactAllowedEmail` is unconfigured or invalid.
 */
function isAllowedAuthorEmail(
  email: string,
  exactAllowedEmail: string | undefined,
): boolean {
  const expected = exactAllowedEmail?.trim() ?? "";
  if (expected.length === 0 || !GITHUB_NOREPLY_EMAIL_RE.test(expected)) {
    return false;
  }
  const trimmed = email.trim();
  if (!GITHUB_NOREPLY_EMAIL_RE.test(trimmed)) return false;
  return trimmed.toLowerCase() === expected.toLowerCase();
}

export function isCommitAllNoreply(
  commit: Pick<BareCommitInspection, "authorEmail" | "committerEmail">,
  allowedGitAuthorEmail: string | undefined,
): boolean {
  return (
    isAllowedAuthorEmail(commit.authorEmail, allowedGitAuthorEmail) &&
    isAllowedAuthorEmail(commit.committerEmail, allowedGitAuthorEmail)
  );
}

function evaluateCommitFiles(
  commit: BareCommitInspection,
  limits: { readonly maxBinaryBytes: number; readonly maxSingleFileBytes: number },
  out: FrontGateFinding[],
): number {
  const shortSha = commit.sha.slice(0, 7);
  let commitBytes = 0;
  for (const file of commit.changedFiles) {
    commitBytes += Math.max(0, file.sizeBytes);
    const loc = `commit:${shortSha}:${formatPathToken(file.path)}`;
    if (file.mode === "160000" || file.path === ".gitmodules" || file.path.endsWith("/.gitmodules")) {
      out.push({ category: "git_disallowed_submodule", location: loc, allowable: false });
    }
    if (file.isLfsPointer) {
      out.push({ category: "git_disallowed_lfs", location: loc, allowable: false });
    }
    if (file.isBinary && file.sizeBytes > limits.maxBinaryBytes) {
      out.push({ category: "git_large_binary", location: loc, allowable: false });
    }
    if (file.sizeBytes > limits.maxSingleFileBytes) {
      out.push({ category: "git_invalid_bundle", location: `${loc}:file_size_limit`, allowable: false });
    }
    const normPath = file.path.replace(/^\/+/u, "");
    const normOldPath = file.oldPath?.replace(/^\/+/u, "");
    const touchesProtected =
      isProtectedPath(normPath) ||
      (normOldPath !== undefined && isProtectedPath(normOldPath));
    if (touchesProtected) {
      out.push({ category: "protected_workflow_or_check_config", location: loc, allowable: true });
    }
  }
  return commitBytes;
}

export function evaluateGitPushPolicy(
  branch: GitBranchName,
  commits: readonly BareCommitInspection[],
  options: GitPolicyOptions,
): readonly FrontGateFinding[] {
  const findings: FrontGateFinding[] = [];
  const protectedSet = new Set(options.protectedBranches.map((b) => b.trim().toLowerCase()));
  if (options.remoteDefaultBranch !== undefined && options.remoteDefaultBranch !== null) {
    const trimmedDefault = options.remoteDefaultBranch.trim().toLowerCase();
    if (trimmedDefault.length > 0) protectedSet.add(trimmedDefault);
  }
  if (protectedSet.has(branch.toLowerCase())) {
    findings.push({ category: "git_protected_branch", location: "ref:branch", allowable: false });
  }

  const maxPushCommits = options.maxPushCommits ?? DEFAULT_MAX_PUSH_COMMITS;
  if (commits.length > maxPushCommits) {
    findings.push({ category: "git_invalid_bundle", location: "bundle:commit_limit", allowable: false });
  }

  const limits = {
    maxBinaryBytes: options.maxBinaryFileBytes ?? DEFAULT_MAX_BINARY_FILE_BYTES,
    maxSingleFileBytes: options.maxSingleFileBytes ?? DEFAULT_MAX_SINGLE_FILE_BYTES,
  };
  const maxTotalDiffBytes = options.maxTotalDiffBytes ?? DEFAULT_MAX_TOTAL_DIFF_BYTES;
  let totalDiffBytes = 0;

  for (const commit of commits) {
    const shortSha = commit.sha.slice(0, 7);
    if (!isAllowedAuthorEmail(commit.authorEmail, options.allowedGitAuthorEmail)) {
      findings.push({ category: "git_invalid_author", location: `commit:${shortSha}:author`, allowable: false });
    }
    if (!isAllowedAuthorEmail(commit.committerEmail, options.allowedGitAuthorEmail)) {
      findings.push({ category: "git_invalid_author", location: `commit:${shortSha}:committer`, allowable: false });
    }
    totalDiffBytes += evaluateCommitFiles(commit, limits, findings);
  }

  if (totalDiffBytes > maxTotalDiffBytes) {
    findings.push({ category: "git_invalid_bundle", location: "bundle:total_size_limit", allowable: false });
  }
  return findings;
}
