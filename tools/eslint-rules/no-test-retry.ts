import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import { getObjectPropertyName } from "./ast-helpers.ts";
import { createOrcaRule } from "./rule-creator.ts";

type MessageId = "noTestRetry";

const TEST_ROOT_NAMES = new Set(["it", "test", "describe", "suite"]);

function isZeroLiteral(node: TSESTree.Expression | TSESTree.PrivateIdentifier): boolean {
  return node.type === AST_NODE_TYPES.Literal && node.value === 0;
}

function isTestCallOrSetConfig(callee: TSESTree.Expression): boolean {
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return TEST_ROOT_NAMES.has(callee.name);
  }
  if (callee.type === AST_NODE_TYPES.CallExpression) {
    return isTestCallOrSetConfig(callee.callee);
  }
  if (callee.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  if (
    callee.object.type === AST_NODE_TYPES.Identifier &&
    (callee.object.name === "vi" || callee.object.name === "vitest") &&
    !callee.computed &&
    callee.property.type === AST_NODE_TYPES.Identifier &&
    callee.property.name === "setConfig"
  ) {
    return true;
  }
  return isTestCallOrSetConfig(callee.object);
}

function checkRetryOptionObject(
  obj: TSESTree.ObjectExpression,
  report: (prop: TSESTree.Property) => void,
): void {
  for (const prop of obj.properties) {
    if (prop.type !== AST_NODE_TYPES.Property) {
      continue;
    }
    if (getObjectPropertyName(prop) !== "retry") {
      continue;
    }
    if (prop.value.type !== AST_NODE_TYPES.Literal || !isZeroLiteral(prop.value)) {
      report(prop);
    }
  }
}

export const noTestRetryRule = createOrcaRule<[], MessageId>({
  name: "no-test-retry",
  meta: {
    type: "problem",
    defaultOptions: [],
    docs: {
      description: "禁止在 Vitest 配置或测试用例中开启自动重跑（retry）",
    },
    schema: [],
    messages: {
      noTestRetry:
        "禁止开启测试自动重跑（retry 必须为 0 或不配置）。测试偶发失败不得靠自动重跑压住症状，请先复现并查清根因修复（见 docs/adr/0004-no-stopgaps-rules-enforced-by-programs.md 与 docs/adr/0012-code-standards-layout-docs.md）。",
    },
  },
  create(context) {
    const isVitestConfig = /(?:^|\/)vitest\.config\.[cm]?[jt]s$/u.test(
      context.filename.replaceAll("\\", "/"),
    );

    const reportProp = (prop: TSESTree.Property): void => {
      context.report({ node: prop, messageId: "noTestRetry" });
    };

    return {
      CallExpression(node) {
        if (!isTestCallOrSetConfig(node.callee)) {
          return;
        }
        for (const arg of node.arguments) {
          if (arg.type === AST_NODE_TYPES.ObjectExpression) {
            checkRetryOptionObject(arg, reportProp);
          }
        }
      },
      Property(node) {
        if (!isVitestConfig) {
          return;
        }
        if (
          getObjectPropertyName(node) === "test" &&
          node.value.type === AST_NODE_TYPES.ObjectExpression
        ) {
          checkRetryOptionObject(node.value, reportProp);
        }
      },
    };
  },
});
