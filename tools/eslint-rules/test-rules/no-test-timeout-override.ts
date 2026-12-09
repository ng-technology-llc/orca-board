import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import {
  getObjectPropertyName,
  isTestBlockCallee,
  isViSetConfigCallee,
} from "../core/ast-nodes.ts";
import { createOrcaRule } from "../core/rule-creator.ts";

type MessageId = "noTestTimeoutOverride";

const HOOK_NAMES: ReadonlySet<string> = new Set([
  "beforeAll",
  "beforeEach",
  "afterAll",
  "afterEach",
]);

const TIMEOUT_OPTION_KEYS: ReadonlySet<string> = new Set([
  "timeout",
  "testTimeout",
  "hookTimeout",
]);

function isFunctionNode(node: TSESTree.CallExpressionArgument): boolean {
  return (
    node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    node.type === AST_NODE_TYPES.FunctionExpression
  );
}

function checkTimeoutOptionObject(
  obj: TSESTree.ObjectExpression,
  report: (node: TSESTree.Node) => void,
): void {
  for (const prop of obj.properties) {
    if (prop.type !== AST_NODE_TYPES.Property) {
      continue;
    }
    const propName = getObjectPropertyName(prop);
    if (propName !== null && TIMEOUT_OPTION_KEYS.has(propName)) {
      report(prop);
    }
  }
}

function checkObjectArguments(
  args: readonly TSESTree.CallExpressionArgument[],
  report: (node: TSESTree.Node) => void,
): void {
  for (const arg of args) {
    if (arg.type === AST_NODE_TYPES.ObjectExpression) {
      checkTimeoutOptionObject(arg, report);
    }
  }
}

function checkTestBlockCall(
  node: TSESTree.CallExpression,
  report: (node: TSESTree.Node) => void,
): void {
  checkObjectArguments(node.arguments, report);
  const thirdArg = node.arguments[2];
  if (
    thirdArg !== undefined &&
    !isFunctionNode(thirdArg) &&
    thirdArg.type !== AST_NODE_TYPES.ObjectExpression
  ) {
    report(thirdArg);
  }
}

function isHookCall(callee: TSESTree.Expression): boolean {
  return callee.type === AST_NODE_TYPES.Identifier && HOOK_NAMES.has(callee.name);
}

export const noTestTimeoutOverrideRule = createOrcaRule<[], MessageId>({
  name: "no-test-timeout-override",
  meta: {
    type: "problem",
    defaultOptions: [],
    docs: {
      description: "禁止在单条测试、钩子或 vi.setConfig 中私自覆盖超时，统一由 vitest.config.ts 分层限时",
    },
    schema: [],
    messages: {
      noTestTimeoutOverride:
        "禁止在单条测试、钩子或 vi.setConfig 中私自覆盖超时。请由 vitest.config.ts 的三层 projects 统一限时：纯内存单元测试放 *.test.ts（3 秒），轻量集成测试放 *.integration.test.ts（5 秒），真实外部进程端到端测试放 *.e2e.test.ts（20 秒）（见 Issue #59）。",
    },
  },
  create(context) {
    const reportNode = (node: TSESTree.Node): void => {
      context.report({ node, messageId: "noTestTimeoutOverride" });
    };

    return {
      CallExpression(node) {
        if (isHookCall(node.callee)) {
          const timeoutArg = node.arguments[1];
          if (timeoutArg !== undefined) {
            reportNode(timeoutArg);
          }
          return;
        }
        if (isViSetConfigCallee(node.callee)) {
          checkObjectArguments(node.arguments, reportNode);
          return;
        }
        if (isTestBlockCallee(node.callee)) {
          checkTestBlockCall(node, reportNode);
        }
      },
    };
  },
});
