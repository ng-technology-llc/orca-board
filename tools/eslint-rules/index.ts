import { noChineseInSourceRule } from "./no-chinese-in-source.ts";
import { noCoverageIgnoreCommentRule } from "./no-coverage-ignore-comment.ts";
import { noDirectJsonParseRule } from "./no-direct-json-parse.ts";
import { noDuplicatedConventionsRule } from "./no-duplicated-conventions.ts";
import { noFixedSleepInTestRule } from "./no-fixed-sleep-in-test.ts";
import { noHardcodedJsxTextRule } from "./no-hardcoded-jsx-text.ts";
import { noHeavyOpsInUnitTestRule } from "./no-heavy-ops-in-unit-test.ts";
import { noHubStateSqlBypassRule } from "./no-hub-state-sql-bypass.ts";
import { noHubTimerDispatchRule } from "./no-hub-timer-dispatch.ts";
import { noMockOwnModulesRule } from "./no-mock-own-modules.ts";
import { noSwallowedErrorRule } from "./no-swallowed-error.ts";
import { noTestRetryRule } from "./no-test-retry.ts";
import { noTestTimeoutOverrideRule } from "./no-test-timeout-override.ts";
import { noTodoCommentRule } from "./no-todo-comment.ts";
import { noUnboundedTestCompileRule } from "./no-unbounded-test-compile.ts";

/**
 * 与 typescript-eslint 的 CompatiblePlugin 保持一致：
 * ESLint 10 defineConfig 的通用 Plugin.rules 类型与 @typescript-eslint/utils 的
 * TSESLint.RuleModule 存在逆变差异，因此对外暴露结构兼容的插件元数据接口。
 */
export interface LocalEslintPlugin {
  readonly meta: {
    readonly name: string;
    readonly version: string;
  };
}

const localPlugin = {
  meta: {
    name: "@orca-board/eslint-plugin-local",
    version: "0.0.0",
  },
  rules: {
    "no-chinese-in-source": noChineseInSourceRule,
    "no-coverage-ignore-comment": noCoverageIgnoreCommentRule,
    "no-direct-json-parse": noDirectJsonParseRule,
    "no-duplicated-conventions": noDuplicatedConventionsRule,
    "no-fixed-sleep-in-test": noFixedSleepInTestRule,
    "no-hardcoded-jsx-text": noHardcodedJsxTextRule,
    "no-heavy-ops-in-unit-test": noHeavyOpsInUnitTestRule,
    "no-hub-state-sql-bypass": noHubStateSqlBypassRule,
    "no-hub-timer-dispatch": noHubTimerDispatchRule,
    "no-mock-own-modules": noMockOwnModulesRule,
    "no-swallowed-error": noSwallowedErrorRule,
    "no-test-retry": noTestRetryRule,
    "no-test-timeout-override": noTestTimeoutOverrideRule,
    "no-todo-comment": noTodoCommentRule,
    "no-unbounded-test-compile": noUnboundedTestCompileRule,
  },
};

export const orcaPlugin: LocalEslintPlugin = localPlugin;
