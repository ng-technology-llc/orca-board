import type { EnvRecord } from "./argv.ts";
import {
  GIT_DISALLOWED_GLOBAL_FLAGS,
  GIT_GLOBAL_BOOLEAN_FLAGS,
  GIT_GLOBAL_EQUALS_FLAGS,
  GIT_GLOBAL_EXIT_FLAGS,
  GIT_GLOBAL_VALUE_FLAGS,
} from "./constants.ts";
import { findDisallowedGitEnvVars } from "./env-policy.ts";

export type GitGlobalParseResult =
  | { readonly kind: "exit_flag"; readonly globalArgs: readonly string[] }
  | { readonly kind: "no_subcommand"; readonly globalArgs: readonly string[] }
  | {
      readonly kind: "deny";
      readonly code:
        | "unrecognized_global_flag"
        | "disallowed_global_flag"
        | "disallowed_env_var"
        | "missing_global_flag_value";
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
      readonly disallowedEnvVars: readonly string[];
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

function isDisallowedGlobalFlag(arg: string): boolean {
  if (GIT_DISALLOWED_GLOBAL_FLAGS.has(arg)) return true;
  if (arg.startsWith("-c") && arg.length > 2) return true;
  const eqIdx = arg.indexOf("=");
  if (eqIdx > 2 && GIT_DISALLOWED_GLOBAL_FLAGS.has(arg.slice(0, eqIdx))) return true;
  return false;
}

function stepSingleGlobalFlag(arg: string, chdirPaths: string[]): "matched" | "unmatched" {
  if (GIT_GLOBAL_BOOLEAN_FLAGS.has(arg)) return "matched";
  if (arg.startsWith("-C") && arg.length > 2) {
    chdirPaths.push(arg.slice(2));
    return "matched";
  }
  const eqIdx = arg.indexOf("=");
  if (eqIdx > 2 && GIT_GLOBAL_EQUALS_FLAGS.has(arg.slice(0, eqIdx))) {
    return "matched";
  }
  return "unmatched";
}

type GlobalTokenOutcome =
  | { readonly kind: "advance"; readonly nextIndex: number }
  | { readonly kind: "done"; readonly result: GitGlobalParseResult };

function stepLeadingGlobalToken(
  args: readonly string[],
  index: number,
  arg: string,
  chdirPaths: string[],
  disallowedEnvVars: readonly string[],
): GlobalTokenOutcome {
  if (isDisallowedGlobalFlag(arg)) {
    return { kind: "done", result: { kind: "deny", code: "disallowed_global_flag", detail: arg } };
  }
  if (GIT_GLOBAL_EXIT_FLAGS.has(arg)) {
    return { kind: "done", result: { kind: "exit_flag", globalArgs: args.slice(0, index) } };
  }
  if (GIT_GLOBAL_VALUE_FLAGS.has(arg)) {
    const val = args[index + 1];
    if (val === undefined) {
      return { kind: "done", result: { kind: "deny", code: "missing_global_flag_value", detail: arg } };
    }
    if (arg === "-C") chdirPaths.push(val);
    return { kind: "advance", nextIndex: index + 2 };
  }
  if (stepSingleGlobalFlag(arg, chdirPaths) === "matched") {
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
      disallowedEnvVars,
    },
  };
}

/**
 * Parses leading Git global options strictly:
 * - Rejects `-c`, `--config-env`, `--exec-path`, `--git-dir`, `--work-tree`, `--bare`
 * - Rejects any unknown leading flag fail-closed
 * - In `ai-account` mode, rejects any non-whitelisted `GIT_*` / dangerous env var
 */
export function parseGitGlobalArgs(
  args: readonly string[],
  env?: EnvRecord,
  mode: "guard" | "ai-account" = "guard",
): GitGlobalParseResult {
  const disallowedEnvVars = findDisallowedGitEnvVars(env);
  if (mode === "ai-account" && disallowedEnvVars[0] !== undefined) {
    return { kind: "deny", code: "disallowed_env_var", detail: disallowedEnvVars[0] };
  }
  const chdirPaths: string[] = [];
  for (let i = 0; i < args.length; ) {
    const arg = args[i];
    if (arg === undefined) break;
    const outcome = stepLeadingGlobalToken(args, i, arg, chdirPaths, disallowedEnvVars);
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
