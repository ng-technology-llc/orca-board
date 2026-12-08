import { parseGitEnvConfigOverrides, type EnvRecord } from "./argv.ts";
import {
  GIT_GLOBAL_BOOLEAN_FLAGS,
  GIT_GLOBAL_EQUALS_FLAGS,
  GIT_GLOBAL_EXIT_FLAGS,
  GIT_GLOBAL_VALUE_FLAGS,
} from "./constants.ts";

export interface InlineAliasOverride {
  readonly kind: "value" | "unresolvable_env";
  readonly value?: string;
  readonly envVar?: string;
}

export type GitGlobalParseResult =
  | { readonly kind: "exit_flag"; readonly globalArgs: readonly string[] }
  | { readonly kind: "no_subcommand"; readonly globalArgs: readonly string[] }
  | {
      readonly kind: "deny";
      readonly code:
        | "unrecognized_global_flag"
        | "missing_global_flag_value"
        | "invalid_config_env"
        | "disallowed_global_flag";
      readonly detail: string;
    }
  | {
      readonly kind: "subcommand";
      readonly subcommand: string;
      readonly subcommandIndex: number;
      readonly globalArgs: readonly string[];
      readonly subcommandArgs: readonly string[];
      readonly chdirPaths: readonly string[];
      readonly repoPath?: string;
      readonly inlineAliases: ReadonlyMap<string, InlineAliasOverride>;
      readonly hasConfigInclude: boolean;
      readonly hasUnresolvableConfigEnv: boolean;
      readonly unresolvableConfigEnvVar?: string;
      readonly remoteOverrideKeys: readonly string[];
      readonly hasGitDirOrWorkTree: boolean;
      readonly hasExecPathEnv: boolean;
    };

export function joinPosixPaths(paths: readonly string[]): string | undefined {
  let acc: string | undefined;
  for (const raw of paths) {
    if (raw.length === 0) continue;
    if (acc === undefined || raw.startsWith("/")) {
      acc = raw;
    } else {
      acc = acc.endsWith("/") ? `${acc}${raw}` : `${acc}/${raw}`;
    }
  }
  return acc;
}

interface GlobalScanContext {
  readonly chdirPaths: string[];
  readonly aliases: Map<string, InlineAliasOverride>;
  readonly remoteOverrideKeys: string[];
  hasConfigInclude: boolean;
  hasUnresolvableConfigEnv: boolean;
  unresolvableConfigEnvVar: string | undefined;
  hasGitDirOrWorkTree: boolean;
  hasExecPathEnv: boolean;
}

function classifyConfigKey(lowerKey: string, ctx: GlobalScanContext): void {
  if (lowerKey.startsWith("include.") || lowerKey.startsWith("includeif.")) {
    ctx.hasConfigInclude = true;
  }
  if (lowerKey.startsWith("remote.") || lowerKey.startsWith("url.")) {
    ctx.remoteOverrideKeys.push(lowerKey);
  }
}

function recordDirectConfigEntry(rawEntry: string, ctx: GlobalScanContext): void {
  const eqIdx = rawEntry.indexOf("=");
  const key = (eqIdx === -1 ? rawEntry : rawEntry.slice(0, eqIdx)).trim().toLowerCase();
  if (key.length === 0) return;
  classifyConfigKey(key, ctx);
  if (!key.startsWith("alias.")) return;
  const aliasName = key.slice("alias.".length);
  if (aliasName.length === 0) return;
  const value = eqIdx === -1 ? "true" : rawEntry.slice(eqIdx + 1);
  ctx.aliases.set(aliasName, { kind: "value", value });
}

function recordConfigEnvEntry(
  rawEntry: string,
  env: EnvRecord | undefined,
  ctx: GlobalScanContext,
): void {
  const eqIdx = rawEntry.indexOf("=");
  if (eqIdx <= 0) return;
  const key = rawEntry.slice(0, eqIdx).trim().toLowerCase();
  classifyConfigKey(key, ctx);
  const envVar = rawEntry.slice(eqIdx + 1);
  const resolved = env?.[envVar];
  if (resolved === undefined) {
    ctx.hasUnresolvableConfigEnv = true;
    ctx.unresolvableConfigEnvVar ??= envVar;
  }
  if (!key.startsWith("alias.")) return;
  const aliasName = key.slice("alias.".length);
  if (aliasName.length === 0) return;
  ctx.aliases.set(
    aliasName,
    resolved !== undefined ? { kind: "value", value: resolved } : { kind: "unresolvable_env", envVar },
  );
}

function hasNonEmptyEnvVar(env: EnvRecord | undefined, key: string): boolean {
  const val = env?.[key];
  return val !== undefined && val.length > 0;
}

function seedEnvContext(
  env: EnvRecord | undefined,
): { readonly ok: true; readonly ctx: GlobalScanContext } | { readonly ok: false; readonly deny: GitGlobalParseResult } {
  const envOverrides = parseGitEnvConfigOverrides(env);
  if (!envOverrides.ok) {
    return {
      ok: false,
      deny: { kind: "deny", code: "invalid_config_env", detail: envOverrides.detail },
    };
  }
  const ctx: GlobalScanContext = {
    chdirPaths: [],
    aliases: new Map(),
    remoteOverrideKeys: [],
    hasConfigInclude: false,
    hasUnresolvableConfigEnv: false,
    unresolvableConfigEnvVar: undefined,
    hasGitDirOrWorkTree:
      hasNonEmptyEnvVar(env, "GIT_DIR") || hasNonEmptyEnvVar(env, "GIT_WORK_TREE"),
    hasExecPathEnv: hasNonEmptyEnvVar(env, "GIT_EXEC_PATH"),
  };
  for (const entry of envOverrides.entries) {
    const lowerKey = entry.key.trim().toLowerCase();
    classifyConfigKey(lowerKey, ctx);
    if (lowerKey.startsWith("alias.")) {
      const aliasName = lowerKey.slice("alias.".length);
      if (aliasName.length > 0) ctx.aliases.set(aliasName, { kind: "value", value: entry.value });
    }
  }
  return { ok: true, ctx };
}

function stepSingleTokenGlobalFlag(
  arg: string,
  env: EnvRecord | undefined,
  ctx: GlobalScanContext,
): "matched" | "disallowed_exec_path" | "unmatched" {
  if (GIT_GLOBAL_BOOLEAN_FLAGS.has(arg)) return "matched";
  if (arg.startsWith("--exec-path=")) return "disallowed_exec_path";
  if (arg.startsWith("-C") && arg.length > 2) {
    ctx.chdirPaths.push(arg.slice(2));
    return "matched";
  }
  if (arg.startsWith("-c") && arg.length > 2) {
    recordDirectConfigEntry(arg.slice(2), ctx);
    return "matched";
  }
  const eqIdx = arg.indexOf("=");
  if (eqIdx <= 0) return "unmatched";
  const flagName = arg.slice(0, eqIdx);
  if (!GIT_GLOBAL_EQUALS_FLAGS.has(flagName)) return "unmatched";
  if (flagName === "--git-dir" || flagName === "--work-tree") ctx.hasGitDirOrWorkTree = true;
  if (flagName === "--config-env") recordConfigEnvEntry(arg.slice(eqIdx + 1), env, ctx);
  return "matched";
}

type GlobalStepOutcome =
  | { readonly kind: "advance"; readonly nextIndex: number }
  | { readonly kind: "done"; readonly result: GitGlobalParseResult };

function stepGlobalToken(params: {
  readonly args: readonly string[];
  readonly index: number;
  readonly arg: string;
  readonly env: EnvRecord | undefined;
  readonly ctx: GlobalScanContext;
}): GlobalStepOutcome {
  const { args, index, arg, env, ctx } = params;
  if (GIT_GLOBAL_EXIT_FLAGS.has(arg)) {
    return { kind: "done", result: { kind: "exit_flag", globalArgs: args.slice(0, index) } };
  }
  if (GIT_GLOBAL_VALUE_FLAGS.has(arg)) {
    const val = args[index + 1];
    if (val === undefined) {
      return { kind: "done", result: { kind: "deny", code: "missing_global_flag_value", detail: arg } };
    }
    if (arg === "-C") ctx.chdirPaths.push(val);
    else if (arg === "-c") recordDirectConfigEntry(val, ctx);
    else if (arg === "--config-env") recordConfigEnvEntry(val, env, ctx);
    else if (arg === "--git-dir" || arg === "--work-tree") ctx.hasGitDirOrWorkTree = true;
    return { kind: "advance", nextIndex: index + 2 };
  }
  const singleRes = stepSingleTokenGlobalFlag(arg, env, ctx);
  if (singleRes === "matched") return { kind: "advance", nextIndex: index + 1 };
  if (singleRes === "disallowed_exec_path") {
    return { kind: "done", result: { kind: "deny", code: "disallowed_global_flag", detail: arg } };
  }
  if (arg.startsWith("-")) {
    return { kind: "done", result: { kind: "deny", code: "unrecognized_global_flag", detail: arg } };
  }
  const repoPath = joinPosixPaths(ctx.chdirPaths);
  return {
    kind: "done",
    result: {
      kind: "subcommand",
      subcommand: arg,
      subcommandIndex: index,
      globalArgs: args.slice(0, index),
      subcommandArgs: args.slice(index + 1),
      chdirPaths: ctx.chdirPaths,
      ...(repoPath !== undefined ? { repoPath } : {}),
      inlineAliases: ctx.aliases,
      hasConfigInclude: ctx.hasConfigInclude,
      hasUnresolvableConfigEnv: ctx.hasUnresolvableConfigEnv,
      ...(ctx.unresolvableConfigEnvVar !== undefined
        ? { unresolvableConfigEnvVar: ctx.unresolvableConfigEnvVar }
        : {}),
      remoteOverrideKeys: ctx.remoteOverrideKeys,
      hasGitDirOrWorkTree: ctx.hasGitDirOrWorkTree,
      hasExecPathEnv: ctx.hasExecPathEnv,
    },
  };
}

/**
 * Parses leading Git global options strictly (fail-closed on unknown flags,
 * `--exec-path=`, invalid `GIT_CONFIG_*`, or missing option values).
 */
export function parseGitGlobalArgs(
  args: readonly string[],
  env?: EnvRecord,
): GitGlobalParseResult {
  const seeded = seedEnvContext(env);
  if (!seeded.ok) return seeded.deny;
  const { ctx } = seeded;
  for (let i = 0; i < args.length; ) {
    const arg = args[i];
    if (arg === undefined) break;
    const outcome = stepGlobalToken({ args, index: i, arg, env, ctx });
    if (outcome.kind === "done") return outcome.result;
    i = outcome.nextIndex;
  }
  return { kind: "no_subcommand", globalArgs: args };
}

/**
 * Removes the temporary `core.hooksPath` entry injected by git push wrapper
 * from `GIT_CONFIG_PARAMETERS`.
 */
export function stripInjectedHooksPathParam(
  rawParams: string | undefined,
  injectedHooksDir: string,
): string | undefined {
  if (rawParams === undefined || rawParams.length === 0) return undefined;
  const token = `'core.hooksPath'='${injectedHooksDir.replaceAll("'", "'\\''")}'`;
  let cleaned = rawParams;
  if (cleaned === token) cleaned = "";
  else if (cleaned.endsWith(` ${token}`)) cleaned = cleaned.slice(0, -(token.length + 1));
  else if (cleaned.startsWith(`${token} `)) cleaned = cleaned.slice(token.length + 1);
  else cleaned = cleaned.replace(` ${token} `, " ");
  const trimmed = cleaned.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
