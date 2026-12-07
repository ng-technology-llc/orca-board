import {
  FrontGateFingerprintSchema,
  GITHUB_READ_ACTIONS,
  sha256Hex,
  type FrontGateFinding,
  type FrontGateFingerprint,
  type GitBranchName,
  type GithubProxyOperation,
  type GithubRepoSlug,
  type Identity,
  type ProjectId,
  type ResearchProxyInput,
} from "@orca-board/contract";
import type { BareCommitInspection } from "../../adapters/front-gate/outbound-types.ts";
import { hashLocationPath } from "./git-policy-checker.ts";
import type { LeakScanSection } from "./leak-scanner.ts";

const GITHUB_READ_SET: ReadonlySet<string> = new Set(GITHUB_READ_ACTIONS);
const SAFE_ERROR_CODE_RE = /^[a-z0-9_:-]{1,80}$/iu;

export function isGithubReadAction(action: GithubProxyOperation["action"]): boolean {
  return GITHUB_READ_SET.has(action);
}

export function normalizeSafeErrorCode(reason: string, fallback: string): string {
  const trimmed = reason.trim();
  return SAFE_ERROR_CODE_RE.test(trimmed) ? trimmed : fallback;
}

export function formatActorLabel(identity: Identity): string {
  switch (identity.kind) {
    case "owner":
      return "owner";
    case "role":
      return `role:${identity.role}:${identity.machineCode}`;
    case "standalone_agent":
      return `agent:${identity.agentId}`;
  }
}

export function formatActorScope(identity: Identity): string {
  switch (identity.kind) {
    case "owner":
      return "owner";
    case "role":
      return `role:${identity.role}:${identity.machineCode}:${identity.workGroupId ?? "none"}`;
    case "standalone_agent":
      return `agent:${identity.machineCode}:${identity.agentId}`;
  }
}

export function isFindingsSubset(
  currentFindings: readonly FrontGateFinding[],
  approvedFindings: readonly FrontGateFinding[],
): boolean {
  if (currentFindings.length === 0) return true;
  const approvedKeys = new Set<string>();
  for (const finding of approvedFindings) {
    if (finding.allowable && finding.category !== "secret") {
      approvedKeys.add(`${finding.category}::${finding.location}`);
    }
  }
  return currentFindings.every(
    (f) => f.allowable && f.category !== "secret" && approvedKeys.has(`${f.category}::${f.location}`),
  );
}

export function computeCanonicalFingerprint(payload: unknown): FrontGateFingerprint {
  return FrontGateFingerprintSchema.parse(sha256Hex(JSON.stringify(payload)));
}

export function computeGitPushFingerprint(params: {
  readonly projectId: ProjectId;
  readonly branch: GitBranchName;
  readonly forceWithLease: boolean;
  readonly commits: readonly BareCommitInspection[];
}): FrontGateFingerprint {
  return computeCanonicalFingerprint({
    channel: "git_push",
    projectId: params.projectId,
    branch: params.branch,
    forceWithLease: params.forceWithLease,
    commits: params.commits.map((c) => ({
      sha: c.sha,
      authorName: c.authorName,
      authorEmail: c.authorEmail,
      committerName: c.committerName,
      committerEmail: c.committerEmail,
      message: c.message,
      files: c.changedFiles.map((f) => `${f.status}:${f.mode}:${f.oldPath ?? ""}->${f.path}:${String(f.sizeBytes)}`),
    })),
  });
}

function stripLineNumberSuffix(location: string): string {
  const idx = location.lastIndexOf(":");
  if (idx <= 0) return location;
  const tail = location.slice(idx + 1);
  return /^\d+$/u.test(tail) ? location.slice(0, idx) : location;
}

function collectSingleCommitSections(
  commit: BareCommitInspection,
  out: LeakScanSection[],
): void {
  const shortSha = commit.sha.slice(0, 7);
  if (commit.message.length > 0) out.push({ location: `commit:${shortSha}:message`, text: commit.message });
  if (commit.authorName.length > 0) out.push({ location: `commit:${shortSha}:author_name`, text: commit.authorName });
  if (commit.committerName.length > 0) out.push({ location: `commit:${shortSha}:committer_name`, text: commit.committerName });
  for (const file of commit.changedFiles) {
    out.push({ location: `commit:${shortSha}:${hashLocationPath(file.path)}:name`, text: file.path });
    if (file.oldPath !== undefined && file.oldPath.length > 0) {
      out.push({ location: `commit:${shortSha}:${hashLocationPath(file.oldPath)}:old_name`, text: file.oldPath });
    }
  }
  const groupedByFile = new Map<string, string[]>();
  for (const added of commit.addedLines) {
    const fileLoc = stripLineNumberSuffix(added.location);
    const bucket = groupedByFile.get(fileLoc);
    if (bucket === undefined) groupedByFile.set(fileLoc, [added.text]);
    else bucket.push(added.text);
  }
  for (const [fileLoc, lines] of groupedByFile.entries()) {
    out.push({ location: fileLoc, text: lines.join("\n") });
  }
}

/**
 * Collects all outbound text sections for a git push:
 * branch name, commit metadata, changed/renamed paths, and per-file aggregated added lines.
 */
export function collectCommitTextSections(
  branch: GitBranchName,
  commits: readonly BareCommitInspection[],
): readonly LeakScanSection[] {
  const sections: LeakScanSection[] = [{ location: "branch", text: branch }];
  for (const commit of commits) collectSingleCommitSections(commit, sections);
  return sections;
}

function appendEditSections(
  op: Extract<GithubProxyOperation, { readonly action: "issue_edit" | "pr_edit" }>,
  out: LeakScanSection[],
): void {
  if (op.title !== undefined) out.push({ location: "title", text: op.title });
  if (op.body !== undefined) out.push({ location: "body", text: op.body });
  if (op.addLabels !== undefined && op.addLabels.length > 0) out.push({ location: "addLabels", text: op.addLabels.join(", ") });
  if (op.removeLabels !== undefined && op.removeLabels.length > 0) out.push({ location: "removeLabels", text: op.removeLabels.join(", ") });
}

export function extractGithubWriteSections(
  op: GithubProxyOperation,
): readonly LeakScanSection[] {
  const sections: LeakScanSection[] = [];
  switch (op.action) {
    case "issue_create":
      sections.push({ location: "title", text: op.title }, { location: "body", text: op.body });
      if (op.labels !== undefined && op.labels.length > 0) sections.push({ location: "labels", text: op.labels.join(", ") });
      return sections;
    case "issue_comment":
    case "pr_comment":
    case "pr_review":
      return [{ location: "body", text: op.body }];
    case "issue_edit":
    case "pr_edit":
      appendEditSections(op, sections);
      return sections;
    case "pr_create":
      sections.push({ location: "title", text: op.title }, { location: "body", text: op.body }, { location: "head", text: op.head });
      if (op.base !== undefined) sections.push({ location: "base", text: op.base });
      return sections;
    case "issue_list":
    case "issue_view":
    case "pr_list":
    case "pr_view":
    case "pr_checks":
    case "pr_diff":
    case "repo_view":
      return [];
  }
}

export function summarizePushTarget(repo: GithubRepoSlug, branch: GitBranchName): string {
  return `${repo}:branch#${sha256Hex(branch).slice(0, 12)}`;
}

export function summarizeGithubTarget(repo: GithubRepoSlug, op: GithubProxyOperation): string {
  switch (op.action) {
    case "issue_comment":
    case "issue_edit":
    case "issue_view":
      return `${repo}#${String(op.issueNumber)}`;
    case "pr_comment":
    case "pr_edit":
    case "pr_review":
    case "pr_view":
    case "pr_checks":
    case "pr_diff":
      return `${repo}#${String(op.prNumber)}`;
    case "pr_create":
      return `${repo}:pr_head#${sha256Hex(op.head).slice(0, 12)}`;
    case "issue_create":
    case "issue_list":
    case "pr_list":
    case "repo_view":
      return repo;
  }
}

export function summarizeResearchTarget(input: ResearchProxyInput): string {
  switch (input.action) {
    case "search":
      return "research:search";
    case "create":
      return "research:new";
    case "get":
    case "update":
      return `research:memo#${sha256Hex(input.memoId).slice(0, 12)}`;
  }
}
