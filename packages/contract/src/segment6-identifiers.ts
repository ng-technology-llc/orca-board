import { z } from "zod";

const FRONT_GATE_BLOCK_ID_PATTERN = /^fgb:[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/u;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/u;
const GITHUB_REPO_SLUG_PATTERN = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/u;
const GIT_BRANCH_FORBIDDEN_CHARS_PATTERN = /(?:\.\.|@\{|[ ~^:?*\\[])/u;
const MEMO_ID_PATTERN = /^(?:memos\/)?[A-Za-z0-9_-]{1,128}$/u;

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export const FrontGateBlockIdSchema = z
  .string()
  .min(12)
  .max(68)
  .regex(
    FRONT_GATE_BLOCK_ID_PATTERN,
    "blockId must be an opaque fgb:<id> identifier",
  );
export type FrontGateBlockId = z.infer<typeof FrontGateBlockIdSchema>;

export const FrontGateFingerprintSchema = z
  .string()
  .length(64)
  .regex(SHA256_HEX_PATTERN, "contentFingerprint must be a 64-char lowercase SHA-256 hex digest");
export type FrontGateFingerprint = z.infer<typeof FrontGateFingerprintSchema>;

export const GithubRepoSlugSchema = z
  .string()
  .min(3)
  .max(201)
  .regex(GITHUB_REPO_SLUG_PATTERN, "repo must match owner/repo format");
export type GithubRepoSlug = z.infer<typeof GithubRepoSlugSchema>;

function isValidGitBranchName(name: string): boolean {
  if (
    name === "HEAD" ||
    name === "@" ||
    name.startsWith("-") ||
    name.startsWith("/") ||
    name.endsWith("/") ||
    name.endsWith(".") ||
    name.includes("//") ||
    name.startsWith("refs/") ||
    hasAsciiControlChar(name) ||
    GIT_BRANCH_FORBIDDEN_CHARS_PATTERN.test(name)
  ) {
    return false;
  }
  const segments = name.split("/");
  return segments.every(
    (seg) => seg.length > 0 && !seg.startsWith(".") && !seg.endsWith(".lock"),
  );
}

export const GitBranchNameSchema = z
  .string()
  .min(1)
  .max(200)
  .refine(
    isValidGitBranchName,
    "branch must satisfy git check-ref-format --branch without refs/ prefix",
  );
export type GitBranchName = z.infer<typeof GitBranchNameSchema>;

function isValidGithubLabelName(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed !== value) return false;
  if (trimmed === "." || trimmed === "..") return false;
  if (hasAsciiControlChar(trimmed)) return false;
  return !/[\\/?#]/u.test(trimmed);
}

export const GithubLabelNameSchema = z
  .string()
  .min(1)
  .max(80)
  .refine(
    isValidGithubLabelName,
    "label must be a valid GitHub label without path traversal or control characters",
  );

export const ResearchMemoIdSchema = z
  .string()
  .min(1)
  .max(140)
  .regex(MEMO_ID_PATTERN, "memoId must be a valid Memos identifier");
export type ResearchMemoId = z.infer<typeof ResearchMemoIdSchema>;

export const FRONT_GATE_CHANNELS = [
  "git_push",
  "github_write",
  "research_write",
] as const;
export const FrontGateChannelSchema = z.enum(FRONT_GATE_CHANNELS);
export type FrontGateChannel = z.infer<typeof FrontGateChannelSchema>;

export const FRONT_GATE_LEAK_CATEGORIES = [
  "secret",
  "private_word",
  "owner_quote",
  "home_path_or_hostname",
  "email",
] as const;
export const FrontGateLeakCategorySchema = z.enum(FRONT_GATE_LEAK_CATEGORIES);
export type FrontGateLeakCategory = z.infer<typeof FrontGateLeakCategorySchema>;

export const FRONT_GATE_POLICY_CATEGORIES = [
  "protected_workflow_or_check_config",
  "git_disallowed_ref",
  "git_protected_branch",
  "git_invalid_author",
  "git_disallowed_submodule",
  "git_disallowed_lfs",
  "git_large_binary",
  "git_invalid_bundle",
] as const;

export const FRONT_GATE_FINDING_CATEGORIES = [
  ...FRONT_GATE_LEAK_CATEGORIES,
  ...FRONT_GATE_POLICY_CATEGORIES,
] as const;
export const FrontGateFindingCategorySchema = z.enum(
  FRONT_GATE_FINDING_CATEGORIES,
);
export type FrontGateFindingCategory = z.infer<
  typeof FrontGateFindingCategorySchema
>;

export const NON_APPROVABLE_FINDING_CATEGORIES: ReadonlySet<FrontGateFindingCategory> =
  new Set<FrontGateFindingCategory>([
    "secret",
    "git_disallowed_ref",
    "git_protected_branch",
    "git_invalid_author",
    "git_disallowed_submodule",
    "git_disallowed_lfs",
    "git_large_binary",
    "git_invalid_bundle",
  ]);

export function isFindingCategoryApprovable(
  category: FrontGateFindingCategory,
): boolean {
  return !NON_APPROVABLE_FINDING_CATEGORIES.has(category);
}

export const FRONT_GATE_BLOCK_STATUSES = [
  "pending",
  "approved",
  "consumed",
] as const;
export const FrontGateBlockStatusSchema = z.enum(FRONT_GATE_BLOCK_STATUSES);
export type FrontGateBlockStatus = z.infer<typeof FrontGateBlockStatusSchema>;

export const GITHUB_READ_ACTIONS = [
  "issue_list",
  "issue_view",
  "pr_list",
  "pr_view",
  "pr_checks",
  "pr_diff",
  "repo_view",
] as const;
export const GithubReadActionSchema = z.enum(GITHUB_READ_ACTIONS);
export type GithubReadAction = z.infer<typeof GithubReadActionSchema>;

export const GITHUB_WRITE_ACTIONS = [
  "issue_create",
  "issue_comment",
  "issue_edit",
  "pr_create",
  "pr_comment",
  "pr_edit",
  "pr_review",
] as const;
export const GithubWriteActionSchema = z.enum(GITHUB_WRITE_ACTIONS);
export type GithubWriteAction = z.infer<typeof GithubWriteActionSchema>;

export const GITHUB_ALLOWED_ACTIONS = [
  ...GITHUB_READ_ACTIONS,
  ...GITHUB_WRITE_ACTIONS,
] as const;
export const GithubAllowedActionSchema = z.enum(GITHUB_ALLOWED_ACTIONS);
export type GithubAllowedAction = z.infer<typeof GithubAllowedActionSchema>;

export const RESEARCH_ACTIONS = ["search", "get", "create", "update"] as const;
export const ResearchActionSchema = z.enum(RESEARCH_ACTIONS);
export type ResearchAction = z.infer<typeof ResearchActionSchema>;

export const MAX_GIT_BUNDLE_BASE64_CHARS = 24 * 1024 * 1024;
export const DEFAULT_MAX_BINARY_FILE_BYTES = 512 * 1024;
export const DEFAULT_MAX_SINGLE_FILE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_TOTAL_DIFF_BYTES = 10 * 1024 * 1024;
export const DEFAULT_MAX_PUSH_COMMITS = 200;
export const DEFAULT_OWNER_QUOTE_PROSE_THRESHOLD_UNITS = 20;
export const DEFAULT_OWNER_QUOTE_UNSTRIPPED_THRESHOLD_UNITS = 36;
export const DEFAULT_OWNER_QUOTE_SHINGLE_K = 6;
export const DEFAULT_OWNER_QUOTE_MAX_GAP_TOKENS = 3;
