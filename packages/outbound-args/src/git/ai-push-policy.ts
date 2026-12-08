import type { GitCommandDecision } from "./push.ts";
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

function validateAiSingleRefspec(
  ref: ParsedGitRefspec | undefined,
):
  | { readonly ok: true; readonly sourceRef?: string; readonly destinationBranch?: string }
  | { readonly ok: false; readonly code: string; readonly detail: string } {
  if (ref === undefined) return { ok: true };
  if (ref.force || ref.negative || ref.isDeletion || ref.isTag || ref.isNotes) {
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

/**
 * Validates a resolved Git command against the stricter ADR 0018 AI-account
 * push policy (single branch refspec only, no force/tags/all/mirror/delete/URLs,
 * preserving `<src>` in `<src>:<dst>`).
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
  const firstDisallowed = decision.flags.disallowedAiFlags[0];
  if (firstDisallowed !== undefined) {
    return { ok: false, code: "disallowed_push_flag", detail: firstDisallowed };
  }
  const firstUnknown = decision.flags.unknownFlags[0];
  if (firstUnknown !== undefined) {
    return { ok: false, code: "unknown_push_flag", detail: firstUnknown };
  }
  if (decision.remote !== undefined && isGitRemoteUrlLike(decision.remote)) {
    return { ok: false, code: "disallowed_remote_url", detail: decision.remote };
  }
  if (decision.refspecs.length > 1) {
    return { ok: false, code: "multiple_refspecs", detail: String(decision.refspecs.length) };
  }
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
