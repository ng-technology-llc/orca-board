import { ArgvSchema } from "../guard-shared.ts";

export const GIT_GLOBAL_VALUE_FLAGS: ReadonlySet<string> = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--attr-source",
]);

const GIT_GLOBAL_EXIT_FLAGS = new Set([
  "-v",
  "--version",
  "-h",
  "--help",
  "--html-path",
  "--man-path",
  "--info-path",
  "--exec-path",
]);

const GIT_PUSH_VALUE_FLAGS = new Set([
  "-o",
  "--push-option",
  "--repo",
  "--receive-pack",
  "--exec",
]);

export type GitCommandPlan =
  | { readonly kind: "passthrough" }
  | {
      readonly kind: "push";
      readonly globalArgs: readonly string[];
      readonly sanitizedPushArgs: readonly string[];
      readonly skipRepoHook: boolean;
    };

function findGitSubcommandIndex(args: readonly string[]): number {
  for (let i = 0; i < args.length; ) {
    const arg = args[i];
    if (arg === undefined || arg === "--" || GIT_GLOBAL_EXIT_FLAGS.has(arg)) {
      return -1;
    }
    if (GIT_GLOBAL_VALUE_FLAGS.has(arg)) {
      i += 2;
      continue;
    }
    if (arg.startsWith("-")) {
      i += 1;
      continue;
    }
    return i;
  }
  return -1;
}

function isPushValueFlag(arg: string): boolean {
  if (GIT_PUSH_VALUE_FLAGS.has(arg)) return true;
  return (
    arg.startsWith("-") &&
    !arg.startsWith("--") &&
    arg.length > 2 &&
    arg.endsWith("o") &&
    /^[A-Za-z]+$/.test(arg.slice(1))
  );
}

interface PushSanitizeState {
  readonly sanitizedPushArgs: string[];
  skipRepoHook: boolean;
  afterDoubleDash: boolean;
}

function stepPushArg(
  pushArgs: readonly string[],
  index: number,
  arg: string,
  state: PushSanitizeState,
): number | "help" {
  if (state.afterDoubleDash) {
    state.sanitizedPushArgs.push(arg);
    return index + 1;
  }
  if (arg === "--") {
    state.afterDoubleDash = true;
    state.sanitizedPushArgs.push(arg);
    return index + 1;
  }
  if (isPushValueFlag(arg)) {
    state.sanitizedPushArgs.push(arg);
    const val = pushArgs[index + 1];
    if (val !== undefined) {
      state.sanitizedPushArgs.push(val);
      return index + 2;
    }
    return index + 1;
  }
  if (arg === "-h" || arg === "--help") return "help";
  if (arg === "--no-verify") {
    state.skipRepoHook = true;
    return index + 1;
  }
  if (arg === "--verify") state.skipRepoHook = false;
  state.sanitizedPushArgs.push(arg);
  return index + 1;
}

/**
 * 解析 git 参数：识别是否为 push（排除 --help/-h），并处理 --no-verify 使其不绕过防泄露检查。
 */
export function analyzeGitArgs(rawArgs: readonly string[]): GitCommandPlan {
  const args = ArgvSchema.parse(rawArgs);
  const subcommandIndex = findGitSubcommandIndex(args);
  if (subcommandIndex === -1 || args[subcommandIndex] !== "push") {
    return { kind: "passthrough" };
  }

  const pushArgs = args.slice(subcommandIndex + 1);
  const state: PushSanitizeState = {
    sanitizedPushArgs: [],
    skipRepoHook: false,
    afterDoubleDash: false,
  };

  for (let i = 0; i < pushArgs.length; ) {
    const arg = pushArgs[i];
    if (arg === undefined) break;
    const next = stepPushArg(pushArgs, i, arg, state);
    if (next === "help") return { kind: "passthrough" };
    i = next;
  }

  return {
    kind: "push",
    globalArgs: args.slice(0, subcommandIndex),
    sanitizedPushArgs: state.sanitizedPushArgs,
    skipRepoHook: state.skipRepoHook,
  };
}

/**
 * 从 GIT_CONFIG_PARAMETERS 中移除为 push 临时注入的 core.hooksPath 项。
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
