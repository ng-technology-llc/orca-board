import {
  createInitialPushState,
  stepLongPushFlag,
  stepShortPushCluster,
  type PushParseState,
  type PushStepResult,
} from "./push-flags.ts";
import { parseGitPushRefspec, type ParsedGitRefspec } from "./refspec.ts";

export type GitDenyCode =
  | "disallowed_subcommand"
  | "unrecognized_subcommand"
  | "unrecognized_global_flag"
  | "disallowed_global_flag"
  | "missing_global_flag_value"
  | "invalid_config_env"
  | "unresolvable_config_include"
  | "disallowed_config_override"
  | "shell_alias_denied"
  | "invalid_alias"
  | "alias_depth_exceeded"
  | "alias_lookup_failed"
  | "unresolvable_config_env"
  | "disallowed_push_flag"
  | "unrecognized_push_flag"
  | "force_refspec_denied"
  | "invalid_refspec";

export interface GitPushFlagsSummary {
  readonly force: boolean;
  readonly forceWithLease: boolean;
  readonly forceIfIncludes: boolean;
  readonly delete: boolean;
  readonly tags: boolean;
  readonly all: boolean;
  readonly mirror: boolean;
  readonly prune: boolean;
  readonly signed: boolean;
  readonly dryRun: boolean;
  readonly setUpstream: boolean;
  readonly pushOptions: readonly string[];
  readonly disallowedAiFlags: readonly string[];
  readonly unknownFlags: readonly string[];
}

export interface ParsedGitPushPlan {
  readonly globalArgs: readonly string[];
  readonly sanitizedPushArgs: readonly string[];
  readonly skipRepoHook: boolean;
  readonly repoPath?: string;
  readonly remote?: string;
  readonly refspecs: readonly ParsedGitRefspec[];
  readonly flags: GitPushFlagsSummary;
  readonly hasGitDirOrWorkTree: boolean;
  readonly hasExecPathEnv: boolean;
  readonly remoteConfigOverrideKeys: readonly string[];
}

export type GitCommandDecision =
  | { readonly kind: "passthrough"; readonly subcommand?: string }
  | ({ readonly kind: "push" } & ParsedGitPushPlan)
  | { readonly kind: "deny"; readonly code: GitDenyCode; readonly detail: string };

export interface ParseGitPushContext {
  readonly repoPath?: string;
  readonly hasGitDirOrWorkTree?: boolean;
  readonly hasExecPathEnv?: boolean;
  readonly remoteConfigOverrideKeys?: readonly string[];
}

function parseAllRefspecs(
  rawRefspecs: readonly string[],
):
  | { readonly ok: true; readonly refspecs: readonly ParsedGitRefspec[] }
  | { readonly ok: false; readonly decision: GitCommandDecision } {
  const refspecs: ParsedGitRefspec[] = [];
  for (const raw of rawRefspecs) {
    const parsed = parseGitPushRefspec(raw);
    if (!parsed.ok) {
      return { ok: false, decision: { kind: "deny", code: "invalid_refspec", detail: raw } };
    }
    if (parsed.refspec.force) {
      return { ok: false, decision: { kind: "deny", code: "force_refspec_denied", detail: raw } };
    }
    refspecs.push(parsed.refspec);
  }
  return { ok: true, refspecs };
}

function stepPushToken(
  pushArgs: readonly string[],
  index: number,
  arg: string,
  state: PushParseState,
): PushStepResult {
  if (!state.afterDoubleDash) {
    if (arg === "--") {
      state.afterDoubleDash = true;
      state.sanitizedPushArgs.push(arg);
      return { kind: "next", index: index + 1 };
    }
    if (arg.startsWith("--")) return stepLongPushFlag(pushArgs, index, arg, state);
    if (arg.startsWith("-") && arg.length >= 2) {
      return stepShortPushCluster(pushArgs, index, arg, state);
    }
  }
  state.positionals.push(arg);
  state.sanitizedPushArgs.push(arg);
  return { kind: "next", index: index + 1 };
}

function buildPushFlagsSummary(state: PushParseState): GitPushFlagsSummary {
  return {
    force: state.force,
    forceWithLease: state.forceWithLease,
    forceIfIncludes: state.forceIfIncludes,
    delete: state.delete,
    tags: state.tags,
    all: state.all,
    mirror: state.mirror,
    prune: state.prune,
    signed: state.signed,
    dryRun: state.dryRun,
    setUpstream: state.setUpstream,
    pushOptions: state.pushOptions,
    disallowedAiFlags: state.disallowedAiFlags,
    unknownFlags: state.unknownFlags,
  };
}

export function parseGitPushInvocation(
  globalArgs: readonly string[],
  pushArgs: readonly string[],
  context?: ParseGitPushContext,
): GitCommandDecision {
  const remoteOverrides = context?.remoteConfigOverrideKeys ?? [];
  if (remoteOverrides.length > 0) {
    return { kind: "deny", code: "disallowed_config_override", detail: remoteOverrides[0] ?? "remote" };
  }
  const state = createInitialPushState();
  for (let i = 0; i < pushArgs.length; ) {
    const arg = pushArgs[i];
    if (arg === undefined) break;
    const step = stepPushToken(pushArgs, i, arg, state);
    if (step.kind === "help") return { kind: "passthrough", subcommand: "push" };
    if (step.kind === "deny") return { kind: "deny", code: step.code, detail: step.detail };
    i = step.index;
  }

  // Real git push: positional <repository> takes precedence over --repo=<repository>.
  const firstPos = state.positionals[0];
  if (state.repoFlagValue !== undefined && firstPos !== undefined && firstPos.startsWith("+")) {
    return { kind: "deny", code: "force_refspec_denied", detail: firstPos };
  }
  const remote = firstPos ?? state.repoFlagValue;
  const parsedRefs = parseAllRefspecs(state.positionals.slice(1));
  if (!parsedRefs.ok) return parsedRefs.decision;

  return {
    kind: "push",
    globalArgs,
    sanitizedPushArgs: state.sanitizedPushArgs,
    skipRepoHook: state.skipRepoHook,
    ...(context?.repoPath !== undefined ? { repoPath: context.repoPath } : {}),
    ...(remote !== undefined ? { remote } : {}),
    refspecs: parsedRefs.refspecs,
    hasGitDirOrWorkTree: context?.hasGitDirOrWorkTree === true,
    hasExecPathEnv: context?.hasExecPathEnv === true,
    remoteConfigOverrideKeys: remoteOverrides,
    flags: buildPushFlagsSummary(state),
  };
}
