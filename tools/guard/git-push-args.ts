import {
  GIT_GLOBAL_VALUE_FLAGS,
  GIT_SAFE_PASSTHROUGH_SUBCOMMANDS,
  resolveGitCommand,
  resolveGitCommandSync,
  stripInjectedHooksPathParam,
  type GitCommandDecision,
  type GitDenyCode,
  type ResolveGitCommandOptions,
} from "@orca-board/outbound-args";

export { GIT_GLOBAL_VALUE_FLAGS, GIT_SAFE_PASSTHROUGH_SUBCOMMANDS, stripInjectedHooksPathParam };

export type GitCommandPlan =
  | { readonly kind: "passthrough" }
  | {
      readonly kind: "push";
      readonly globalArgs: readonly string[];
      readonly sanitizedPushArgs: readonly string[];
      readonly skipRepoHook: boolean;
    }
  | {
      readonly kind: "deny";
      readonly code: GitDenyCode;
      readonly reason: string;
    };

function formatGitDenyReason(code: GitDenyCode, detail: string): string {
  switch (code) {
    case "disallowed_subcommand":
      return `已拦下 git ${detail}：禁止绕过 git push 直接调用底层远端写或间接执行子命令。`;
    case "unrecognized_subcommand":
      return `已拦下未识别的 git 子命令（${detail}）：不能确认非远端写入，拒绝直接放行。`;
    case "unrecognized_global_flag":
      return `已拦下未识别的 git 全局参数（${detail}）：不能确认后续子命令类型，拒绝直接放行。`;
    case "missing_global_flag_value":
      return `已拦下 git 命令：全局参数 ${detail} 缺少参数值。`;
    case "shell_alias_denied":
      return `已拦下 git 别名 ${detail}：禁止放行以 ! 开头的 shell 别名。`;
    case "invalid_alias":
      return `已拦下 git 别名 ${detail}：别名语法无法解析，不能查就不放行。`;
    case "alias_depth_exceeded":
      return `已拦下 git 别名 ${detail}：别名展开层级超限（可能存在循环别名）。`;
    case "alias_lookup_failed":
      return `已拦下 git 命令：查询别名配置失败（${detail}），不能查就不放行。`;
    case "unresolvable_config_env":
      return `已拦下 git 命令：--config-env 指定的环境变量（${detail}）缺失或无法解析，拒绝直接放行。`;
    case "force_refspec_denied":
      return `已拦下 git push：禁止使用带 + 的强推 refspec（${detail}）。`;
    case "invalid_refspec":
      return `已拦下 git push：非法的 refspec（${detail}）。`;
  }
}

function adaptDecisionToPlan(decision: GitCommandDecision): GitCommandPlan {
  if (decision.kind === "passthrough") return { kind: "passthrough" };
  if (decision.kind === "deny") {
    return {
      kind: "deny",
      code: decision.code,
      reason: formatGitDenyReason(decision.code, decision.detail),
    };
  }
  return {
    kind: "push",
    globalArgs: decision.globalArgs,
    sanitizedPushArgs: decision.sanitizedPushArgs,
    skipRepoHook: decision.skipRepoHook,
  };
}

/**
 * 同步解析 git 参数：识别是否为 push（含内联别名展开）、底层远端写拒绝、+ 强推拒绝，并处理 --no-verify。
 */
export function analyzeGitArgs(
  rawArgs: readonly string[],
  options?: Omit<ResolveGitCommandOptions, "lookupConfigAlias">,
): GitCommandPlan {
  return adaptDecisionToPlan(resolveGitCommandSync(rawArgs, options));
}

/**
 * 异步解析 git 参数：在同步解析基础上通过受控只读 git config 查询展开仓库与全局别名。
 */
export async function analyzeGitArgsAsync(
  rawArgs: readonly string[],
  options?: ResolveGitCommandOptions,
): Promise<GitCommandPlan> {
  return adaptDecisionToPlan(await resolveGitCommand(rawArgs, options));
}
