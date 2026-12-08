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
      readonly hasConfigFlag: boolean;
      readonly disallowedEnvVars: readonly string[];
    };

/**
 * Exact (key, value) pairs allowed with `-c` in `guard` mode:
 * - Hardening / display flags used by `@orca-board/leak-scan` & IDE integrations
 *   (all strictly disabling external execution or normalizing paths).
 */
const ALLOWED_EXACT_GIT_CONFIG_PAIRS: Readonly<Record<string, string>> = {
  "core.hookspath": "/dev/null",
  "core.fsmonitor": "false",
  "core.pager": "cat",
  "core.sshcommand": "false",
  "core.quotepath": "false",
  "diff.noprefix": "false",
};

const CREDENTIAL_HELPER_KEY_RE = /^credential(?:\.[^\s"'\\]+)?\.helper$/u;
const GH_CREDENTIAL_HELPER_VAL_RE =
  /^!(?:gh|(?:"(\/[A-Za-z0-9._/@+-]+\/gh)"|(\/[A-Za-z0-9._/@+-]+\/gh))) auth git-credential$/u;

/**
 * Narrow `-c` (key, value) whitelist for `guard` mode:
 * 1. `credential[.<url>].helper=` (empty) or `!"<abs-path>/gh" auth git-credential` / `!gh auth git-credential`
 * 2. Exact external-exec-disabling / display pairs (`core.hooksPath=/dev/null`,
 *    `core.fsmonitor=false`, `core.pager=cat`, `core.sshCommand=false`,
 *    `core.quotepath=false`, `diff.noprefix=false`).
 */
export function isAllowedGitConfigOverride(rawEntry: string): boolean {
  const eqIdx = rawEntry.indexOf("=");
  if (eqIdx <= 0) return false;
  const key = rawEntry.slice(0, eqIdx).trim().toLowerCase();
  const value = rawEntry.slice(eqIdx + 1);
  if (CREDENTIAL_HELPER_KEY_RE.test(key)) {
    return value === "" || GH_CREDENTIAL_HELPER_VAL_RE.test(value);
  }
  const expected = ALLOWED_EXACT_GIT_CONFIG_PAIRS[key];
  return expected !== undefined && value === expected;
}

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
  | { readonly kind: "advance"; readonly nextIndex: number; readonly sawConfigFlag?: boolean }
  | { readonly kind: "done"; readonly result: GitGlobalParseResult };

function stepConfigFlagToken(
  args: readonly string[],
  index: number,
  arg: string,
  mode: "guard" | "ai-account",
): GlobalTokenOutcome {
  if (mode === "ai-account") {
    return { kind: "done", result: { kind: "deny", code: "disallowed_global_flag", detail: arg } };
  }
  if (arg === "-c") {
    const val = args[index + 1];
    if (val === undefined) {
      return { kind: "done", result: { kind: "deny", code: "missing_global_flag_value", detail: arg } };
    }
    return isAllowedGitConfigOverride(val)
      ? { kind: "advance", nextIndex: index + 2, sawConfigFlag: true }
      : { kind: "done", result: { kind: "deny", code: "disallowed_global_flag", detail: `-c ${val}` } };
  }
  const attachedVal = arg.slice(2);
  return isAllowedGitConfigOverride(attachedVal)
    ? { kind: "advance", nextIndex: index + 1, sawConfigFlag: true }
    : { kind: "done", result: { kind: "deny", code: "disallowed_global_flag", detail: arg } };
}

function stepLeadingGlobalToken(params: {
  readonly args: readonly string[];
  readonly index: number;
  readonly arg: string;
  readonly chdirPaths: string[];
  readonly hasConfigFlag: boolean;
  readonly disallowedEnvVars: readonly string[];
  readonly mode: "guard" | "ai-account";
}): GlobalTokenOutcome {
  const { args, index, arg, chdirPaths, hasConfigFlag, disallowedEnvVars, mode } = params;
  if (arg === "-c" || (arg.startsWith("-c") && arg.length > 2)) {
    return stepConfigFlagToken(args, index, arg, mode);
  }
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
      hasConfigFlag,
      disallowedEnvVars,
    },
  };
}

/**
 * Parses leading Git global options strictly:
 * - Rejects behavior-changing/dangerous env vars explicitly in both modes
 * - Allows only narrow whitelisted `-c (key, value)` pairs in `guard` mode (denied in `ai-account`)
 * - Rejects `--config-env`, `--exec-path`, `--git-dir`, `--work-tree`, `--bare` and any unknown leading flag
 */
export function parseGitGlobalArgs(
  args: readonly string[],
  env?: EnvRecord,
  mode: "guard" | "ai-account" = "guard",
): GitGlobalParseResult {
  const modeDeniedEnv = findDisallowedGitEnvVars(env, mode);
  if (modeDeniedEnv[0] !== undefined) {
    return { kind: "deny", code: "disallowed_env_var", detail: modeDeniedEnv[0] };
  }
  const aiDeniedEnv = findDisallowedGitEnvVars(env, "ai-account");
  const chdirPaths: string[] = [];
  let hasConfigFlag = false;
  for (let i = 0; i < args.length; ) {
    const arg = args[i];
    if (arg === undefined) break;
    const outcome = stepLeadingGlobalToken({
      args,
      index: i,
      arg,
      chdirPaths,
      hasConfigFlag,
      disallowedEnvVars: aiDeniedEnv,
      mode,
    });
    if (outcome.kind === "done") return outcome.result;
    if (outcome.sawConfigFlag === true) hasConfigFlag = true;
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
