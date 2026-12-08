import type { GitCommandDecision, ParsedGitPushPlan } from "./push.ts";
import { isGitRemoteUrlLike, type ParsedGitRefspec } from "./refspec.ts";

export interface AiAccountPushPlan {
  readonly repoPath?: string;
  readonly remote?: string;
  readonly sourceRef?: string;
  readonly destinationBranch?: string;
  readonly hasExplicitSource: boolean;
  readonly forceWithLease: boolean;
}

export type AiAccountPushValidationResult =
  | { readonly ok: true; readonly kind: "help" }
  | { readonly ok: true; readonly kind: "push"; readonly plan: AiAccountPushPlan }
  | { readonly ok: false; readonly code: string; readonly detail: string };

export type AiPushSourceRefCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "mismatched_source_ref" | "disallowed_refspec"; readonly detail: string };

type ParsedAiRefToken =
  | { readonly kind: "symbolic_head" }
  | { readonly kind: "branch"; readonly name: string };

const FORBIDDEN_BRANCH_CHAR_RE = /[\s~^:?*[\\]/u;

function hasControlOrDelChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Validates a concrete Git branch name (without `refs/heads/`) following
 * `git check-ref-format --branch` rules, rejecting symbolic `HEAD`, `@`,
 * `refs/` prefixes, revision syntax (`~`, `^`, `@{`), `..`, control/whitespace
 * characters, leading `-`, leading/trailing `/`, trailing `.`, `//`, leading
 * `.` path components, and `.lock` suffixes.
 */
function isValidGitBranchName(name: string): boolean {
  if (name.length === 0 || name === "HEAD" || name === "@") return false;
  if (name.startsWith("refs/") || name.startsWith("-")) return false;
  if (name.startsWith("/") || name.endsWith("/") || name.endsWith(".")) return false;
  if (name.includes("//") || name.includes("..") || name.includes("@{")) return false;
  if (FORBIDDEN_BRANCH_CHAR_RE.test(name) || hasControlOrDelChar(name)) return false;
  const segments = name.split("/");
  return segments.every((seg) => seg.length > 0 && !seg.startsWith(".") && !seg.endsWith(".lock"));
}

/**
 * Parses a refspec side exactly once without rewriting `refs/heads/HEAD` into
 * symbolic `HEAD`: only bare `"HEAD"` parses as `symbolic_head`; any concrete
 * branch or single-prefix `refs/heads/<branch>` must satisfy `isValidGitBranchName`.
 */
function parseStrictAiRefToken(raw: string): ParsedAiRefToken | null {
  if (raw === "HEAD") return { kind: "symbolic_head" };
  const branch = raw.startsWith("refs/heads/") ? raw.slice("refs/heads/".length) : raw;
  return isValidGitBranchName(branch) ? { kind: "branch", name: branch } : null;
}

function verifyImplicitSourceRef(
  plan: Pick<AiAccountPushPlan, "sourceRef" | "destinationBranch">,
  validCurrent: string | null,
): AiPushSourceRefCheckResult {
  if (validCurrent === null) {
    return { ok: false, code: "disallowed_refspec", detail: "detached_head" };
  }
  if (plan.sourceRef === undefined && plan.destinationBranch === undefined) {
    return { ok: true };
  }
  const srcParsed = plan.sourceRef !== undefined ? parseStrictAiRefToken(plan.sourceRef) : undefined;
  const dstParsed =
    plan.destinationBranch !== undefined ? parseStrictAiRefToken(plan.destinationBranch) : undefined;
  if (srcParsed === null) {
    return { ok: false, code: "disallowed_refspec", detail: plan.sourceRef ?? "" };
  }
  if (dstParsed === null) {
    return { ok: false, code: "disallowed_refspec", detail: plan.destinationBranch ?? "" };
  }
  if (
    srcParsed !== undefined &&
    dstParsed !== undefined &&
    (srcParsed.kind !== dstParsed.kind ||
      (srcParsed.kind === "branch" && dstParsed.kind === "branch" && srcParsed.name !== dstParsed.name))
  ) {
    return { ok: false, code: "mismatched_source_ref", detail: `${plan.sourceRef ?? ""}:${plan.destinationBranch ?? ""}` };
  }
  const single = srcParsed ?? dstParsed;
  if (single === undefined) return { ok: false, code: "disallowed_refspec", detail: "missing_ref" };
  if (single.kind === "symbolic_head") return { ok: true };
  return single.name === validCurrent
    ? { ok: true }
    : { ok: false, code: "mismatched_source_ref", detail: `${single.name}:${validCurrent}` };
}

/**
 * Verifies that an AI-account push refspec (explicit `<src>:<dst>`, single-segment
 * refspec, or omitted refspec) targets a valid concrete Git branch and pushes
 * the matching branch tip rather than an arbitrary revision, detached `HEAD`,
 * `refs/heads/HEAD`, explicit `:HEAD`, or another branch.
 */
export function verifyAiPushSourceRefMatchesBranch(
  plan: Pick<AiAccountPushPlan, "sourceRef" | "destinationBranch" | "hasExplicitSource">,
  currentBranch: string | null,
): AiPushSourceRefCheckResult {
  const validCurrent =
    currentBranch !== null && isValidGitBranchName(currentBranch) ? currentBranch : null;
  if (!plan.hasExplicitSource) {
    return verifyImplicitSourceRef(plan, validCurrent);
  }
  if (plan.sourceRef === undefined || plan.sourceRef.length === 0) {
    return { ok: false, code: "disallowed_refspec", detail: "missing_source_ref" };
  }
  if (plan.destinationBranch === undefined || plan.destinationBranch.length === 0) {
    return { ok: false, code: "disallowed_refspec", detail: "missing_destination_branch" };
  }
  const srcParsed = parseStrictAiRefToken(plan.sourceRef);
  if (srcParsed === null) {
    return { ok: false, code: "disallowed_refspec", detail: plan.sourceRef };
  }
  const dstParsed = parseStrictAiRefToken(plan.destinationBranch);
  if (dstParsed === null || dstParsed.kind !== "branch") {
    return { ok: false, code: "disallowed_refspec", detail: plan.destinationBranch };
  }
  if (srcParsed.kind === "symbolic_head") {
    return validCurrent !== null && dstParsed.name === validCurrent
      ? { ok: true }
      : { ok: false, code: "mismatched_source_ref", detail: `${plan.sourceRef}:${dstParsed.name}` };
  }
  return srcParsed.name === dstParsed.name
    ? { ok: true }
    : { ok: false, code: "mismatched_source_ref", detail: `${plan.sourceRef}:${dstParsed.name}` };
}

function validateAiSingleRefspec(
  ref: ParsedGitRefspec | undefined,
):
  | { readonly ok: true; readonly sourceRef?: string; readonly destinationBranch?: string }
  | { readonly ok: false; readonly code: string; readonly detail: string } {
  if (ref === undefined) return { ok: true };
  if (
    ref.force ||
    ref.negative ||
    ref.isDeletion ||
    ref.isMatching ||
    ref.hasWildcard ||
    ref.isTag ||
    ref.isNotes ||
    ref.destination === null ||
    ref.source === null
  ) {
    return { ok: false, code: "disallowed_refspec", detail: ref.raw };
  }
  const srcParsed = parseStrictAiRefToken(ref.source);
  const dstParsed = parseStrictAiRefToken(ref.destination);
  if (srcParsed === null || dstParsed === null) {
    return { ok: false, code: "disallowed_refspec", detail: ref.raw };
  }
  if (ref.hasExplicitColon && dstParsed.kind !== "branch") {
    return { ok: false, code: "disallowed_refspec", detail: ref.raw };
  }
  return {
    ok: true,
    sourceRef: ref.source,
    destinationBranch: dstParsed.kind === "branch" ? dstParsed.name : "HEAD",
  };
}

function checkAiPushPreconditions(
  plan: ParsedGitPushPlan,
): { readonly ok: false; readonly code: string; readonly detail: string } | null {
  if (plan.hasConfigFlag) {
    return { ok: false, code: "disallowed_global_flag", detail: "-c" };
  }
  if (plan.disallowedEnvVars[0] !== undefined) {
    return { ok: false, code: "disallowed_env_var", detail: plan.disallowedEnvVars[0] };
  }
  if (plan.flags.disallowedAiFlags[0] !== undefined) {
    return { ok: false, code: "disallowed_push_flag", detail: plan.flags.disallowedAiFlags[0] };
  }
  if (plan.flags.unknownFlags[0] !== undefined) {
    return { ok: false, code: "unknown_push_flag", detail: plan.flags.unknownFlags[0] };
  }
  if (plan.remote !== undefined && isGitRemoteUrlLike(plan.remote)) {
    return { ok: false, code: "disallowed_remote_url", detail: plan.remote };
  }
  if (plan.refspecs.length > 1) {
    return { ok: false, code: "multiple_refspecs", detail: String(plan.refspecs.length) };
  }
  return null;
}

/**
 * Validates a resolved Git command against the stricter ADR 0018 AI-account
 * push policy (single concrete branch refspec only, no force/wildcards/matching/
 * tags/all/mirror/delete/URLs, no non-whitelisted `GIT_*` env vars, no global
 * config/repo overrides).
 */
export function validateAiAccountGitPush(
  decision: GitCommandDecision,
): AiAccountPushValidationResult {
  if (decision.kind === "deny") {
    return { ok: false, code: decision.code, detail: decision.detail };
  }
  if (decision.kind === "passthrough") {
    return decision.subcommand === "push"
      ? { ok: true, kind: "help" }
      : { ok: false, code: "not_push_command", detail: decision.subcommand ?? "" };
  }
  const preErr = checkAiPushPreconditions(decision);
  if (preErr !== null) return preErr;
  const refCheck = validateAiSingleRefspec(decision.refspecs[0]);
  if (!refCheck.ok) return refCheck;
  return {
    ok: true,
    kind: "push",
    plan: {
      ...(decision.repoPath !== undefined ? { repoPath: decision.repoPath } : {}),
      ...(decision.remote !== undefined ? { remote: decision.remote } : {}),
      ...(refCheck.sourceRef !== undefined ? { sourceRef: refCheck.sourceRef } : {}),
      ...(refCheck.destinationBranch !== undefined
        ? { destinationBranch: refCheck.destinationBranch }
        : {}),
      hasExplicitSource: decision.refspecs[0]?.hasExplicitColon === true,
      forceWithLease: decision.flags.forceWithLease,
    },
  };
}
