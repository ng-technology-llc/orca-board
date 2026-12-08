import { ArgvSchema, type EnvRecord } from "./argv.ts";
import {
  MAX_GIT_ALIAS_DEPTH,
  buildGitAliasLookupArgs,
  isShellAlias,
  splitGitAliasCommandLine,
  type GitAliasLookupFn,
} from "./alias.ts";
import {
  GIT_REMOTE_WRITE_SUBCOMMANDS,
  GIT_SAFE_PASSTHROUGH_SUBCOMMANDS,
  GIT_SAFE_SUBMODULE_ACTIONS,
} from "./constants.ts";
import {
  joinPosixPaths,
  parseGitGlobalArgs,
  type InlineAliasOverride,
} from "./global.ts";
import { parseGitPushInvocation, type GitCommandDecision } from "./push.ts";

export interface ResolveGitCommandOptions {
  readonly env?: EnvRecord;
  readonly aliases?: Readonly<Record<string, string>>;
  readonly lookupConfigAlias?: GitAliasLookupFn;
}

function classifySubmoduleArgs(subcommandArgs: readonly string[]): GitCommandDecision {
  for (const arg of subcommandArgs) {
    if (arg === "-h" || arg === "--help") return { kind: "passthrough", subcommand: "submodule" };
    if (arg.startsWith("-")) continue;
    if (GIT_SAFE_SUBMODULE_ACTIONS.has(arg)) {
      return { kind: "passthrough", subcommand: "submodule" };
    }
    return { kind: "deny", code: "disallowed_subcommand", detail: `submodule ${arg}` };
  }
  return { kind: "passthrough", subcommand: "submodule" };
}

function isRebaseExecFlag(arg: string): boolean {
  if (arg === "-x" || arg.startsWith("-x")) return true;
  if (arg.startsWith("--ex")) {
    const name = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
    return "--exec".startsWith(name);
  }
  return arg.startsWith("-") && !arg.startsWith("--") && arg.length > 2 && arg.slice(1).includes("x");
}

function classifyRebaseArgs(subcommandArgs: readonly string[]): GitCommandDecision {
  for (const arg of subcommandArgs) {
    if (arg === "--") break;
    if (isRebaseExecFlag(arg)) {
      return { kind: "deny", code: "disallowed_subcommand", detail: `rebase ${arg}` };
    }
  }
  return { kind: "passthrough", subcommand: "rebase" };
}

function classifyBisectArgs(subcommandArgs: readonly string[]): GitCommandDecision {
  for (const arg of subcommandArgs) {
    if (arg === "-h" || arg === "--help") return { kind: "passthrough", subcommand: "bisect" };
    if (arg.startsWith("-")) continue;
    if (arg === "run") return { kind: "deny", code: "disallowed_subcommand", detail: "bisect run" };
    return { kind: "passthrough", subcommand: "bisect" };
  }
  return { kind: "passthrough", subcommand: "bisect" };
}

function buildStaticAliasMap(aliases?: Readonly<Record<string, string>>): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  if (aliases === undefined) return map;
  for (const [k, v] of Object.entries(aliases)) map.set(k.toLowerCase(), v);
  return map;
}

function resolveInlineOrStaticAlias(
  aliasName: string,
  inlineAliases: ReadonlyMap<string, InlineAliasOverride>,
  staticAliases: ReadonlyMap<string, string>,
): { readonly kind: "found"; readonly value: string } | { readonly kind: "unresolvable"; readonly envVar: string } | null {
  const inline = inlineAliases.get(aliasName);
  if (inline !== undefined) {
    return inline.kind === "unresolvable_env"
      ? { kind: "unresolvable", envVar: inline.envVar ?? aliasName }
      : { kind: "found", value: inline.value ?? "" };
  }
  const stat = staticAliases.get(aliasName);
  return stat !== undefined ? { kind: "found", value: stat } : null;
}

function expandAliasTokens(
  aliasName: string,
  aliasValue: string,
  depth: number,
):
  | { readonly ok: true; readonly tokens: readonly string[] }
  | { readonly ok: false; readonly decision: GitCommandDecision } {
  if (isShellAlias(aliasValue)) {
    return { ok: false, decision: { kind: "deny", code: "shell_alias_denied", detail: aliasName } };
  }
  if (depth >= MAX_GIT_ALIAS_DEPTH) {
    return { ok: false, decision: { kind: "deny", code: "alias_depth_exceeded", detail: aliasName } };
  }
  const split = splitGitAliasCommandLine(aliasValue);
  if (!split.ok) {
    return { ok: false, decision: { kind: "deny", code: "invalid_alias", detail: aliasName } };
  }
  return { ok: true, tokens: split.tokens };
}

interface ResolutionState {
  currentArgs: readonly string[];
  readonly accumulatedGlobalArgs: string[];
  readonly accumulatedChdirPaths: string[];
  readonly mergedInlineAliases: Map<string, InlineAliasOverride>;
  readonly staticAliases: ReadonlyMap<string, string>;
  readonly remoteOverrideKeys: string[];
  hasConfigInclude: boolean;
  hasUnresolvableConfigEnv: boolean;
  unresolvableConfigEnvVar: string | undefined;
  hasGitDirOrWorkTree: boolean;
  hasExecPathEnv: boolean;
}

function createResolutionState(
  rawArgs: readonly string[],
  aliases?: Readonly<Record<string, string>>,
): ResolutionState {
  return {
    currentArgs: ArgvSchema.parse(rawArgs),
    accumulatedGlobalArgs: [],
    accumulatedChdirPaths: [],
    mergedInlineAliases: new Map<string, InlineAliasOverride>(),
    staticAliases: buildStaticAliasMap(aliases),
    remoteOverrideKeys: [],
    hasConfigInclude: false,
    hasUnresolvableConfigEnv: false,
    unresolvableConfigEnvVar: undefined,
    hasGitDirOrWorkTree: false,
    hasExecPathEnv: false,
  };
}

function classifyBuiltInSubcommand(
  subcommand: string,
  subcommandArgs: readonly string[],
  state: ResolutionState,
): GitCommandDecision | null {
  if (subcommand === "push") {
    const repoPath = joinPosixPaths(state.accumulatedChdirPaths);
    return parseGitPushInvocation(state.accumulatedGlobalArgs, subcommandArgs, {
      ...(repoPath !== undefined ? { repoPath } : {}),
      hasGitDirOrWorkTree: state.hasGitDirOrWorkTree,
      hasExecPathEnv: state.hasExecPathEnv,
      remoteConfigOverrideKeys: state.remoteOverrideKeys,
    });
  }
  if (GIT_REMOTE_WRITE_SUBCOMMANDS.has(subcommand)) {
    return { kind: "deny", code: "disallowed_subcommand", detail: subcommand };
  }
  if (subcommand === "submodule") return classifySubmoduleArgs(subcommandArgs);
  if (subcommand === "rebase") return classifyRebaseArgs(subcommandArgs);
  if (subcommand === "bisect") return classifyBisectArgs(subcommandArgs);
  if (GIT_SAFE_PASSTHROUGH_SUBCOMMANDS.has(subcommand)) {
    return { kind: "passthrough", subcommand };
  }
  return null;
}

type ParseStepOutcome =
  | { readonly kind: "done"; readonly decision: GitCommandDecision }
  | {
      readonly kind: "need_alias";
      readonly subcommand: string;
      readonly subcommandArgs: readonly string[];
    };

function stepBuiltInOrPrepareAlias(
  state: ResolutionState,
  env: EnvRecord | undefined,
): ParseStepOutcome {
  const parsed = parseGitGlobalArgs(state.currentArgs, env);
  if (parsed.kind === "exit_flag" || parsed.kind === "no_subcommand") {
    return { kind: "done", decision: { kind: "passthrough" } };
  }
  if (parsed.kind === "deny") return { kind: "done", decision: parsed };

  state.accumulatedGlobalArgs.push(...parsed.globalArgs);
  state.accumulatedChdirPaths.push(...parsed.chdirPaths);
  state.remoteOverrideKeys.push(...parsed.remoteOverrideKeys);
  if (parsed.hasConfigInclude) state.hasConfigInclude = true;
  if (parsed.hasGitDirOrWorkTree) state.hasGitDirOrWorkTree = true;
  if (parsed.hasExecPathEnv) state.hasExecPathEnv = true;
  if (parsed.hasUnresolvableConfigEnv) {
    state.hasUnresolvableConfigEnv = true;
    state.unresolvableConfigEnvVar ??= parsed.unresolvableConfigEnvVar;
  }
  for (const [k, v] of parsed.inlineAliases) state.mergedInlineAliases.set(k, v);

  const builtIn = classifyBuiltInSubcommand(parsed.subcommand, parsed.subcommandArgs, state);
  if (builtIn !== null) return { kind: "done", decision: builtIn };
  return {
    kind: "need_alias",
    subcommand: parsed.subcommand,
    subcommandArgs: parsed.subcommandArgs,
  };
}

function advanceAliasStep(
  state: ResolutionState,
  subcommand: string,
  subcommandArgs: readonly string[],
  aliasValue: string,
  depth: number,
): GitCommandDecision | null {
  const expanded = expandAliasTokens(subcommand, aliasValue, depth);
  if (!expanded.ok) return expanded.decision;
  state.currentArgs = [...expanded.tokens, ...subcommandArgs];
  return null;
}

async function lookupAliasAsync(params: {
  readonly subcommand: string;
  readonly state: ResolutionState;
  readonly lookupConfigAlias: GitAliasLookupFn | undefined;
}): Promise<
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly decision: GitCommandDecision }
> {
  const aliasName = params.subcommand.toLowerCase();
  if (params.state.hasUnresolvableConfigEnv) {
    return {
      ok: false,
      decision: {
        kind: "deny",
        code: "unresolvable_config_env",
        detail: params.state.unresolvableConfigEnvVar ?? aliasName,
      },
    };
  }
  // When real git config lookup is available, NEVER short-circuit on in-memory
  // inlineAliases: real git resolves exact precedence across -c, include.path,
  // GIT_CONFIG_COUNT, GIT_CONFIG_PARAMETERS, repo config, and global config.
  if (params.lookupConfigAlias !== undefined) {
    const lookedUp = await params.lookupConfigAlias({
      aliasName,
      lookupArgs: buildGitAliasLookupArgs(params.state.accumulatedGlobalArgs, aliasName),
    });
    if (lookedUp.kind === "error") {
      return { ok: false, decision: { kind: "deny", code: "alias_lookup_failed", detail: lookedUp.message } };
    }
    if (lookedUp.kind === "found") return { ok: true, value: lookedUp.value };
    const statFallback = params.state.staticAliases.get(aliasName);
    if (statFallback !== undefined) return { ok: true, value: statFallback };
    return { ok: false, decision: { kind: "deny", code: "unrecognized_subcommand", detail: params.subcommand } };
  }
  if (params.state.hasConfigInclude) {
    return { ok: false, decision: { kind: "deny", code: "unresolvable_config_include", detail: aliasName } };
  }
  const inlineHit = resolveInlineOrStaticAlias(
    aliasName,
    params.state.mergedInlineAliases,
    params.state.staticAliases,
  );
  if (inlineHit === null) {
    return { ok: false, decision: { kind: "deny", code: "unrecognized_subcommand", detail: params.subcommand } };
  }
  return inlineHit.kind === "unresolvable"
    ? { ok: false, decision: { kind: "deny", code: "unresolvable_config_env", detail: inlineHit.envVar } }
    : { ok: true, value: inlineHit.value };
}

/**
 * Synchronously parses and classifies a Git invocation (fails closed when
 * `include.*` overrides are present and real git lookup is unavailable).
 */
export function resolveGitCommandSync(
  rawArgs: readonly string[],
  options?: Omit<ResolveGitCommandOptions, "lookupConfigAlias">,
): GitCommandDecision {
  const state = createResolutionState(rawArgs, options?.aliases);
  for (let depth = 0; depth <= MAX_GIT_ALIAS_DEPTH; depth += 1) {
    const step = stepBuiltInOrPrepareAlias(state, options?.env);
    if (step.kind === "done") return step.decision;
    if (state.hasConfigInclude) {
      return { kind: "deny", code: "unresolvable_config_include", detail: step.subcommand };
    }
    const aliasHit = resolveInlineOrStaticAlias(
      step.subcommand.toLowerCase(),
      state.mergedInlineAliases,
      state.staticAliases,
    );
    if (aliasHit === null) {
      return { kind: "deny", code: "unrecognized_subcommand", detail: step.subcommand };
    }
    if (aliasHit.kind === "unresolvable") {
      return { kind: "deny", code: "unresolvable_config_env", detail: aliasHit.envVar };
    }
    const denied = advanceAliasStep(state, step.subcommand, step.subcommandArgs, aliasHit.value, depth);
    if (denied !== null) return denied;
  }
  return { kind: "deny", code: "alias_depth_exceeded", detail: rawArgs[0] ?? "" };
}

/**
 * Asynchronously parses and classifies a Git invocation, delegating alias
 * lookup to `lookupConfigAlias` (real `git config --get`) when supplied.
 */
export async function resolveGitCommand(
  rawArgs: readonly string[],
  options?: ResolveGitCommandOptions,
): Promise<GitCommandDecision> {
  const state = createResolutionState(rawArgs, options?.aliases);
  for (let depth = 0; depth <= MAX_GIT_ALIAS_DEPTH; depth += 1) {
    const step = stepBuiltInOrPrepareAlias(state, options?.env);
    if (step.kind === "done") return step.decision;
    const aliasRes = await lookupAliasAsync({
      subcommand: step.subcommand,
      state,
      lookupConfigAlias: options?.lookupConfigAlias,
    });
    if (!aliasRes.ok) return aliasRes.decision;
    const denied = advanceAliasStep(state, step.subcommand, step.subcommandArgs, aliasRes.value, depth);
    if (denied !== null) return denied;
  }
  return { kind: "deny", code: "alias_depth_exceeded", detail: rawArgs[0] ?? "" };
}
