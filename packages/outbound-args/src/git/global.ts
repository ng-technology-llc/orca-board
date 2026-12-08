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
      readonly code: "unrecognized_global_flag" | "missing_global_flag_value";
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

function recordDirectConfigEntry(
  rawEntry: string,
  aliases: Map<string, InlineAliasOverride>,
): void {
  const eqIdx = rawEntry.indexOf("=");
  const key = (eqIdx === -1 ? rawEntry : rawEntry.slice(0, eqIdx)).trim().toLowerCase();
  if (!key.startsWith("alias.")) return;
  const aliasName = key.slice("alias.".length);
  if (aliasName.length === 0) return;
  const value = eqIdx === -1 ? "true" : rawEntry.slice(eqIdx + 1);
  aliases.set(aliasName, { kind: "value", value });
}

function recordConfigEnvEntry(
  rawEntry: string,
  env: EnvRecord | undefined,
  aliases: Map<string, InlineAliasOverride>,
): void {
  const eqIdx = rawEntry.indexOf("=");
  if (eqIdx <= 0) return;
  const key = rawEntry.slice(0, eqIdx).trim().toLowerCase();
  if (!key.startsWith("alias.")) return;
  const aliasName = key.slice("alias.".length);
  if (aliasName.length === 0) return;
  const envVar = rawEntry.slice(eqIdx + 1);
  const resolved = env?.[envVar];
  aliases.set(
    aliasName,
    resolved !== undefined ? { kind: "value", value: resolved } : { kind: "unresolvable_env", envVar },
  );
}

function seedEnvAliases(env: EnvRecord | undefined): Map<string, InlineAliasOverride> {
  const aliases = new Map<string, InlineAliasOverride>();
  for (const entry of parseGitEnvConfigOverrides(env)) {
    const lowerKey = entry.key.trim().toLowerCase();
    if (!lowerKey.startsWith("alias.")) continue;
    const aliasName = lowerKey.slice("alias.".length);
    if (aliasName.length > 0) {
      aliases.set(aliasName, { kind: "value", value: entry.value });
    }
  }
  return aliases;
}

function stepSingleTokenGlobalFlag(
  arg: string,
  env: EnvRecord | undefined,
  chdirPaths: string[],
  aliases: Map<string, InlineAliasOverride>,
): boolean {
  if (GIT_GLOBAL_BOOLEAN_FLAGS.has(arg)) return true;
  if (arg.startsWith("-C") && arg.length > 2) {
    chdirPaths.push(arg.slice(2));
    return true;
  }
  if (arg.startsWith("-c") && arg.length > 2) {
    recordDirectConfigEntry(arg.slice(2), aliases);
    return true;
  }
  const eqIdx = arg.indexOf("=");
  if (eqIdx <= 0) return false;
  const flagName = arg.slice(0, eqIdx);
  if (!GIT_GLOBAL_EQUALS_FLAGS.has(flagName)) return false;
  if (flagName === "--config-env") {
    recordConfigEnvEntry(arg.slice(eqIdx + 1), env, aliases);
  }
  return true;
}

type GlobalStepOutcome =
  | { readonly kind: "advance"; readonly nextIndex: number }
  | { readonly kind: "done"; readonly result: GitGlobalParseResult };

function stepGlobalToken(params: {
  readonly args: readonly string[];
  readonly index: number;
  readonly arg: string;
  readonly env: EnvRecord | undefined;
  readonly chdirPaths: string[];
  readonly aliases: Map<string, InlineAliasOverride>;
}): GlobalStepOutcome {
  const { args, index, arg, env, chdirPaths, aliases } = params;
  if (GIT_GLOBAL_EXIT_FLAGS.has(arg)) {
    return { kind: "done", result: { kind: "exit_flag", globalArgs: args.slice(0, index) } };
  }
  if (GIT_GLOBAL_VALUE_FLAGS.has(arg)) {
    const val = args[index + 1];
    if (val === undefined) {
      return { kind: "done", result: { kind: "deny", code: "missing_global_flag_value", detail: arg } };
    }
    if (arg === "-C") chdirPaths.push(val);
    else if (arg === "-c") recordDirectConfigEntry(val, aliases);
    else if (arg === "--config-env") recordConfigEnvEntry(val, env, aliases);
    return { kind: "advance", nextIndex: index + 2 };
  }
  if (stepSingleTokenGlobalFlag(arg, env, chdirPaths, aliases)) {
    return { kind: "advance", nextIndex: index + 1 };
  }
  if (arg.startsWith("-")) {
    return { kind: "done", result: { kind: "deny", code: "unrecognized_global_flag", detail: arg } };
  }
  const repoPath = joinPosixPaths(chdirPaths);
  return {
    kind: "done",
    result: {
      kind: "subcommand",
      subcommand: arg,
      subcommandIndex: index,
      globalArgs: args.slice(0, index),
      subcommandArgs: args.slice(index + 1),
      chdirPaths,
      ...(repoPath !== undefined ? { repoPath } : {}),
      inlineAliases: aliases,
    },
  };
}

/**
 * Parses leading Git global options strictly (fail-closed on unknown flags or
 * missing option values), handling two-token flags, attached `-C<dir>`/`-c<k=v>`,
 * equals forms (`--config-env=...`, `--attr-source=...`), and env config aliases.
 */
export function parseGitGlobalArgs(
  args: readonly string[],
  env?: EnvRecord,
): GitGlobalParseResult {
  const chdirPaths: string[] = [];
  const aliases = seedEnvAliases(env);
  for (let i = 0; i < args.length; ) {
    const arg = args[i];
    if (arg === undefined) break;
    const outcome = stepGlobalToken({ args, index: i, arg, env, chdirPaths, aliases });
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
