import type { GitCommandDecision, ParsedGitPushPlan } from "./push.ts";
import {
  isGitRemoteUrlLike,
  normalizeBranchDestination,
  type ParsedGitRefspec,
} from "./refspec.ts";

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

/**
 * Verifies that an explicit `<src>:<dst>` refspec pushes the same branch as
 * the destination (or `HEAD` when the checked-out branch equals the destination),
 * because the front-gate `pushCode` API pushes the branch tip of
 * `destinationBranch` rather than an arbitrary `<src>` commit or other branch.
 */
export function verifyAiPushSourceRefMatchesBranch(
  plan: Pick<AiAccountPushPlan, "sourceRef" | "destinationBranch" | "hasExplicitSource">,
  currentBranch: string | null,
): AiPushSourceRefCheckResult {
  if (!plan.hasExplicitSource) return { ok: true };
  if (plan.sourceRef === undefined || plan.sourceRef.length === 0) {
    return { ok: false, code: "disallowed_refspec", detail: "missing_source_ref" };
  }
  const effectiveCurrent =
    currentBranch !== null && currentBranch.length > 0 && currentBranch !== "HEAD"
      ? currentBranch
      : null;
  const targetBranch =
    plan.destinationBranch === undefined || plan.destinationBranch === "HEAD"
      ? effectiveCurrent
      : plan.destinationBranch;
  if (targetBranch === null || targetBranch.length === 0) {
    return { ok: false, code: "mismatched_source_ref", detail: `${plan.sourceRef}:<unresolved>` };
  }
  const normalizedSource = plan.sourceRef.startsWith("refs/heads/")
    ? plan.sourceRef.slice("refs/heads/".length)
    : plan.sourceRef;
  if (normalizedSource === "HEAD") {
    return effectiveCurrent !== null && targetBranch === effectiveCurrent
      ? { ok: true }
      : { ok: false, code: "mismatched_source_ref", detail: `${plan.sourceRef}:${targetBranch}` };
  }
  if (normalizedSource === targetBranch) return { ok: true };
  return { ok: false, code: "mismatched_source_ref", detail: `${plan.sourceRef}:${targetBranch}` };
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
    ref.isNotes
  ) {
    return { ok: false, code: "disallowed_refspec", detail: ref.raw };
  }
  const dest = ref.destination !== null ? normalizeBranchDestination(ref.destination) : null;
  if (dest === null) {
    return { ok: false, code: "disallowed_refspec", detail: ref.raw };
  }
  return {
    ok: true,
    ...(ref.source !== null ? { sourceRef: ref.source } : {}),
    destinationBranch: dest,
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
