import {
  DISALLOWED_AI_PUSH_LONG_FLAGS,
  GIT_PUSH_VALUE_FLAGS,
  PUSH_EQUALS_VALUE_PREFIXES,
  SAFE_AI_PUSH_FLAGS,
} from "./constants.ts";
import { parseGitPushRefspec, type ParsedGitRefspec } from "./refspec.ts";

export type GitDenyCode =
  | "disallowed_subcommand"
  | "unrecognized_subcommand"
  | "unrecognized_global_flag"
  | "missing_global_flag_value"
  | "shell_alias_denied"
  | "invalid_alias"
  | "alias_depth_exceeded"
  | "alias_lookup_failed"
  | "unresolvable_config_env"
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
}

export type GitCommandDecision =
  | { readonly kind: "passthrough"; readonly subcommand?: string }
  | ({ readonly kind: "push" } & ParsedGitPushPlan)
  | { readonly kind: "deny"; readonly code: GitDenyCode; readonly detail: string };

interface PushParseState {
  readonly sanitizedPushArgs: string[];
  readonly positionals: string[];
  readonly pushOptions: string[];
  readonly disallowedAiFlags: string[];
  readonly unknownFlags: string[];
  skipRepoHook: boolean;
  afterDoubleDash: boolean;
  repoFlagValue: string | undefined;
  force: boolean;
  forceWithLease: boolean;
  forceIfIncludes: boolean;
  delete: boolean;
  tags: boolean;
  all: boolean;
  mirror: boolean;
  prune: boolean;
  signed: boolean;
  dryRun: boolean;
  setUpstream: boolean;
}

function createInitialPushState(): PushParseState {
  return {
    sanitizedPushArgs: [],
    positionals: [],
    pushOptions: [],
    disallowedAiFlags: [],
    unknownFlags: [],
    skipRepoHook: false,
    afterDoubleDash: false,
    repoFlagValue: undefined,
    force: false,
    forceWithLease: false,
    forceIfIncludes: false,
    delete: false,
    tags: false,
    all: false,
    mirror: false,
    prune: false,
    signed: false,
    dryRun: false,
    setUpstream: false,
  };
}

function isPushValueFlag(arg: string): boolean {
  if (GIT_PUSH_VALUE_FLAGS.has(arg)) return true;
  return (
    arg.startsWith("-") &&
    !arg.startsWith("--") &&
    arg.length > 2 &&
    arg.endsWith("o") &&
    /^[A-Za-z]+$/u.test(arg.slice(1))
  );
}

function applyShortPushChar(ch: string, state: PushParseState): void {
  if (ch === "f") {
    state.force = true;
    state.disallowedAiFlags.push("-f");
  } else if (ch === "d") {
    state.delete = true;
    state.disallowedAiFlags.push("-d");
  } else if (ch === "n") {
    state.dryRun = true;
    state.disallowedAiFlags.push("-n");
  } else if (ch === "u") {
    state.setUpstream = true;
  } else if (ch === "o") {
    state.disallowedAiFlags.push("-o");
  } else if (ch !== "q" && ch !== "v" && ch !== "4" && ch !== "6") {
    state.unknownFlags.push(`-${ch}`);
  }
}

function recordPushShortCluster(arg: string, state: PushParseState): void {
  const letters = arg.slice(1);
  if (!/^[A-Za-z0-9]+$/u.test(letters)) {
    state.unknownFlags.push(arg);
    return;
  }
  for (const ch of letters) applyShortPushChar(ch, state);
}

function applyDisallowedLongPushFlag(arg: string, state: PushParseState): void {
  if (arg === "--force") state.force = true;
  else if (arg === "--delete") state.delete = true;
  else if (arg === "--tags") state.tags = true;
  else if (arg === "--all" || arg === "--branches") state.all = true;
  else if (arg === "--mirror") state.mirror = true;
  else if (arg === "--prune") state.prune = true;
  else if (arg === "--signed") state.signed = true;
  state.disallowedAiFlags.push(arg);
}

function recordPushLongFlag(arg: string, state: PushParseState): void {
  if (arg === "--force-with-lease" || arg.startsWith("--force-with-lease=")) {
    state.forceWithLease = true;
  } else if (arg === "--force-if-includes") {
    state.forceIfIncludes = true;
  } else if (arg === "--dry-run") {
    state.dryRun = true;
    state.disallowedAiFlags.push(arg);
  } else if (arg === "--set-upstream") {
    state.setUpstream = true;
  } else if (arg.startsWith("--signed=")) {
    state.signed = true;
    state.disallowedAiFlags.push(arg);
  } else if (DISALLOWED_AI_PUSH_LONG_FLAGS.has(arg)) {
    applyDisallowedLongPushFlag(arg, state);
  } else if (!SAFE_AI_PUSH_FLAGS.has(arg) && arg !== "--verify") {
    state.unknownFlags.push(arg);
  }
}

function stepPushEqualsFlag(arg: string, state: PushParseState): boolean {
  for (const prefix of PUSH_EQUALS_VALUE_PREFIXES) {
    if (!arg.startsWith(prefix)) continue;
    const val = arg.slice(prefix.length);
    if (prefix === "--repo=") state.repoFlagValue = val;
    else if (prefix === "--push-option=") {
      state.pushOptions.push(val);
      state.disallowedAiFlags.push(arg);
    } else {
      state.disallowedAiFlags.push(arg);
    }
    state.sanitizedPushArgs.push(arg);
    return true;
  }
  return false;
}

function stepPushValueFlag(
  pushArgs: readonly string[],
  index: number,
  arg: string,
  state: PushParseState,
): number {
  if (!arg.startsWith("--") && arg.length > 2) recordPushShortCluster(arg, state);
  else if (arg !== "--repo") state.disallowedAiFlags.push(arg);
  state.sanitizedPushArgs.push(arg);
  const val = pushArgs[index + 1];
  if (val === undefined) return index + 1;
  state.sanitizedPushArgs.push(val);
  if (arg === "--repo") state.repoFlagValue = val;
  if (arg === "-o" || arg === "--push-option" || arg.endsWith("o")) {
    state.pushOptions.push(val);
  }
  return index + 2;
}

function stepPushArg(
  pushArgs: readonly string[],
  index: number,
  arg: string,
  state: PushParseState,
): number | "help" {
  if (state.afterDoubleDash) {
    state.sanitizedPushArgs.push(arg);
    state.positionals.push(arg);
    return index + 1;
  }
  if (arg === "--") {
    state.afterDoubleDash = true;
    state.sanitizedPushArgs.push(arg);
    return index + 1;
  }
  if (isPushValueFlag(arg)) return stepPushValueFlag(pushArgs, index, arg, state);
  if (stepPushEqualsFlag(arg, state)) return index + 1;
  if (arg === "-h" || arg === "--help") return "help";
  if (arg === "--no-verify") {
    state.skipRepoHook = true;
    state.disallowedAiFlags.push(arg);
    return index + 1;
  }
  if (arg === "--verify") state.skipRepoHook = false;
  if (arg.startsWith("--")) recordPushLongFlag(arg, state);
  else if (arg.startsWith("-") && arg.length >= 2) recordPushShortCluster(arg, state);
  else state.positionals.push(arg);
  state.sanitizedPushArgs.push(arg);
  return index + 1;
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

export function parseGitPushInvocation(
  globalArgs: readonly string[],
  pushArgs: readonly string[],
  repoPath?: string,
): GitCommandDecision {
  const state = createInitialPushState();
  for (let i = 0; i < pushArgs.length; ) {
    const arg = pushArgs[i];
    if (arg === undefined) break;
    const next = stepPushArg(pushArgs, i, arg, state);
    if (next === "help") return { kind: "passthrough", subcommand: "push" };
    i = next;
  }
  const remote = state.repoFlagValue ?? state.positionals[0];
  const rawRefspecs =
    state.repoFlagValue !== undefined ? state.positionals : state.positionals.slice(1);
  const parsedRefs = parseAllRefspecs(rawRefspecs);
  if (!parsedRefs.ok) return parsedRefs.decision;

  return {
    kind: "push",
    globalArgs,
    sanitizedPushArgs: state.sanitizedPushArgs,
    skipRepoHook: state.skipRepoHook,
    ...(repoPath !== undefined ? { repoPath } : {}),
    ...(remote !== undefined ? { remote } : {}),
    refspecs: parsedRefs.refspecs,
    flags: {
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
    },
  };
}
