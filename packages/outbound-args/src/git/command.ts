import {
  MAX_GIT_ALIAS_DEPTH,
  buildGitAliasLookupArgs,
  isShellAlias,
  splitGitAliasCommandLine,
  type GitAliasLookupFn,
} from "./alias.ts";
import { ArgvSchema, type EnvRecord } from "./argv.ts";
import {
  GIT_ALLOWED_SUBCOMMANDS,
  GIT_REMOTE_WRITE_SUBCOMMANDS,
} from "./constants.ts";
import { joinPosixPaths, parseGitGlobalArgs } from "./global.ts";
import { parseGitPushInvocation, type GitCommandDecision } from "./push.ts";
import { validateGitSubcommandArgs } from "./subcommand-args.ts";

export interface ResolveGitCommandOptions {
  readonly env?: EnvRecord;
  readonly mode?: "guard" | "ai-account";
  readonly aliases?: Readonly<Record<string, string>>;
  readonly lookupConfigAlias?: GitAliasLookupFn;
  readonly trustedGhPaths?: readonly string[];
}

function buildStaticAliasMap(aliases?: Readonly<Record<string, string>>): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  if (aliases === undefined) return map;
  for (const [k, v] of Object.entries(aliases)) {
    map.set(k.toLowerCase(), v);
  }
  return map;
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
  readonly staticAliases: ReadonlyMap<string, string>;
  readonly disallowedEnvVars: string[];
  hasConfigFlag: boolean;
}

function createResolutionState(
  rawArgs: readonly string[],
  aliases?: Readonly<Record<string, string>>,
): ResolutionState {
  return {
    currentArgs: ArgvSchema.parse(rawArgs),
    accumulatedGlobalArgs: [],
    accumulatedChdirPaths: [],
    staticAliases: buildStaticAliasMap(aliases),
    disallowedEnvVars: [],
    hasConfigFlag: false,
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
      hasConfigFlag: state.hasConfigFlag,
      disallowedEnvVars: state.disallowedEnvVars,
    });
  }
  if (GIT_REMOTE_WRITE_SUBCOMMANDS.has(subcommand)) {
    return { kind: "deny", code: "disallowed_subcommand", detail: subcommand };
  }
  if (GIT_ALLOWED_SUBCOMMANDS.has(subcommand)) {
    const argsCheck = validateGitSubcommandArgs(subcommand, subcommandArgs);
    return argsCheck.ok
      ? { kind: "passthrough", subcommand }
      : { kind: "deny", code: argsCheck.code, detail: argsCheck.detail };
  }
  return null;
}

type ParseStepOutcome =
  | { readonly kind: "done"; readonly decision: GitCommandDecision }
  | { readonly kind: "need_alias"; readonly subcommand: string; readonly subcommandArgs: readonly string[] };

function stepBuiltInOrPrepareAlias(
  state: ResolutionState,
  env: EnvRecord | undefined,
  mode: "guard" | "ai-account",
  trustedGhPaths: readonly string[] | undefined,
): ParseStepOutcome {
  const parsed = parseGitGlobalArgs(state.currentArgs, env, mode, trustedGhPaths);
  if (parsed.kind === "exit_flag" || parsed.kind === "no_subcommand") {
    return { kind: "done", decision: { kind: "passthrough" } };
  }
  if (parsed.kind === "deny") return { kind: "done", decision: parsed };

  state.accumulatedGlobalArgs.push(...parsed.globalArgs);
  state.accumulatedChdirPaths.push(...parsed.chdirPaths);
  if (parsed.hasConfigFlag) state.hasConfigFlag = true;
  if (state.disallowedEnvVars.length === 0 && parsed.disallowedEnvVars.length > 0) {
    state.disallowedEnvVars.push(...parsed.disallowedEnvVars);
  }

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
  if (params.lookupConfigAlias !== undefined) {
    const lookedUp = await params.lookupConfigAlias({
      aliasName,
      lookupArgs: buildGitAliasLookupArgs(params.state.accumulatedChdirPaths, aliasName),
    });
    if (lookedUp.kind === "error") {
      return { ok: false, decision: { kind: "deny", code: "alias_lookup_failed", detail: lookedUp.message } };
    }
    if (lookedUp.kind === "found") return { ok: true, value: lookedUp.value };
  }
  const statFallback = params.state.staticAliases.get(aliasName);
  if (statFallback !== undefined) return { ok: true, value: statFallback };
  return { ok: false, decision: { kind: "deny", code: "unrecognized_subcommand", detail: params.subcommand } };
}

/**
 * Synchronously parses and classifies a Git invocation strictly against the
 * mechanically generated subcommand/option tables (fail-closed on disallowed
 * global overrides, unknown flags, and unknown subcommands).
 */
export function resolveGitCommandSync(
  rawArgs: readonly string[],
  options?: Omit<ResolveGitCommandOptions, "lookupConfigAlias">,
): GitCommandDecision {
  const mode = options?.mode ?? "guard";
  const state = createResolutionState(rawArgs, options?.aliases);
  for (let depth = 0; depth <= MAX_GIT_ALIAS_DEPTH; depth += 1) {
    const step = stepBuiltInOrPrepareAlias(state, options?.env, mode, options?.trustedGhPaths);
    if (step.kind === "done") return step.decision;
    const aliasValue = state.staticAliases.get(step.subcommand.toLowerCase());
    if (aliasValue === undefined) {
      return { kind: "deny", code: "unrecognized_subcommand", detail: step.subcommand };
    }
    const denied = advanceAliasStep(state, step.subcommand, step.subcommandArgs, aliasValue, depth);
    if (denied !== null) return denied;
  }
  return { kind: "deny", code: "alias_depth_exceeded", detail: rawArgs[0] ?? "" };
}

/**
 * Asynchronously parses and classifies a Git invocation, delegating alias
 * lookup to `lookupConfigAlias` (real `git config --get` under sanitized env).
 */
export async function resolveGitCommand(
  rawArgs: readonly string[],
  options?: ResolveGitCommandOptions,
): Promise<GitCommandDecision> {
  const mode = options?.mode ?? "guard";
  const state = createResolutionState(rawArgs, options?.aliases);
  for (let depth = 0; depth <= MAX_GIT_ALIAS_DEPTH; depth += 1) {
    const step = stepBuiltInOrPrepareAlias(state, options?.env, mode, options?.trustedGhPaths);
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
