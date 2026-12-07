import {
  FrontGateFingerprintSchema,
  GITHUB_READ_ACTIONS,
  sha256Hex,
  type FrontGateFingerprint,
  type GitBranchName,
  type GithubProxyOperation,
  type GithubRepoSlug,
  type Identity,
  type ProjectId,
  type ResearchProxyInput,
} from "@orca-board/contract";
import type { BareCommitInspection } from "../../adapters/front-gate/outbound-types.ts";
import type { LeakScanSection } from "./leak-scanner.ts";

const GITHUB_READ_SET: ReadonlySet<string> = new Set(GITHUB_READ_ACTIONS);

export function isGithubReadAction(action: GithubProxyOperation["action"]): boolean {
  return GITHUB_READ_SET.has(action);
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
      files: c.changedFiles.map((f) => `${f.status}:${f.mode}:${f.path}:${String(f.sizeBytes)}`),
    })),
  });
}

export function collectCommitTextSections(
  branch: GitBranchName,
  commits: readonly BareCommitInspection[],
): readonly LeakScanSection[] {
  const sections: LeakScanSection[] = [{ location: "branch", text: branch }];
  for (const commit of commits) {
    const shortSha = commit.sha.slice(0, 7);
    if (commit.message.length > 0) {
      sections.push({ location: `commit:${shortSha}:message`, text: commit.message });
    }
    if (commit.authorName.length > 0) {
      sections.push({ location: `commit:${shortSha}:author_name`, text: commit.authorName });
    }
    if (commit.committerName.length > 0) {
      sections.push({ location: `commit:${shortSha}:committer_name`, text: commit.committerName });
    }
    for (const added of commit.addedLines) {
      sections.push({ location: added.location, text: added.text });
    }
  }
  return sections;
}

export function extractGithubWriteSections(
  op: GithubProxyOperation,
): readonly LeakScanSection[] {
  const sections: LeakScanSection[] = [];
  switch (op.action) {
    case "issue_create":
      sections.push({ location: "title", text: op.title }, { location: "body", text: op.body });
      if (op.labels !== undefined && op.labels.length > 0) {
        sections.push({ location: "labels", text: op.labels.join(", ") });
      }
      return sections;
    case "issue_comment":
    case "pr_comment":
    case "pr_review":
      return [{ location: "body", text: op.body }];
    case "issue_edit":
    case "pr_edit":
      if (op.title !== undefined) sections.push({ location: "title", text: op.title });
      if (op.body !== undefined) sections.push({ location: "body", text: op.body });
      if (op.addLabels !== undefined && op.addLabels.length > 0) {
        sections.push({ location: "addLabels", text: op.addLabels.join(", ") });
      }
      return sections;
    case "pr_create":
      sections.push(
        { location: "title", text: op.title },
        { location: "body", text: op.body },
        { location: "head", text: op.head },
      );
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

export function summarizeGithubTarget(
  repo: GithubRepoSlug,
  op: GithubProxyOperation,
): string {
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
      return `${repo}:${op.head}`;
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
    case "get":
      return `research:${input.memoId}`;
    case "create":
      return "research:new";
    case "update":
      return `research:${input.memoId}`;
  }
}
