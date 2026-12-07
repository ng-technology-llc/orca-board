import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import { createOrcaRule } from "./rule-creator.ts";

type MessageId = "noMockOwnModule" | "noDynamicMockTarget";

const MOCK_RUNNERS = new Set(["vi", "vitest", "jest"]);
const MOCK_METHODS = new Set([
  "mock",
  "doMock",
  "unmock",
  "doUnmock",
  "importMock",
]);

function isOwnModuleSpecifier(specifier: string): boolean {
  return (
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("@orca-board/") ||
    specifier === "@orca-board" ||
    /^(?:apps|packages|tools)(?:\/|$)/u.test(specifier)
  );
}

function extractStaticString(node: TSESTree.Expression): string | null {
  if (node.type === AST_NODE_TYPES.Literal && typeof node.value === "string") {
    return node.value;
  }
  if (
    node.type === AST_NODE_TYPES.TemplateLiteral &&
    node.expressions.length === 0
  ) {
    return node.quasis[0]?.value.cooked ?? null;
  }
  return null;
}

function getMockApiName(callee: TSESTree.Expression): string | null {
  if (callee.type !== AST_NODE_TYPES.MemberExpression) {
    return null;
  }
  if (
    callee.object.type !== AST_NODE_TYPES.Identifier ||
    !MOCK_RUNNERS.has(callee.object.name)
  ) {
    return null;
  }
  const method = !callee.computed && callee.property.type === AST_NODE_TYPES.Identifier
    ? callee.property.name
    : callee.computed &&
        callee.property.type === AST_NODE_TYPES.Literal &&
        typeof callee.property.value === "string"
      ? callee.property.value
      : null;
  if (method === null || !MOCK_METHODS.has(method)) {
    return null;
  }
  return `${callee.object.name}.${method}`;
}

export const noMockOwnModulesRule = createOrcaRule<[], MessageId>({
  name: "no-mock-own-modules",
  meta: {
    type: "problem",
    defaultOptions: [],
    docs: {
      description: "禁止在测试中用 vi.mock / vi.doMock 等替换项目自己的模块",
    },
    schema: [],
    messages: {
      noMockOwnModule:
        "测试中禁止用 {{api}} 替换项目自己的模块（{{target}}）。请直接测试模块公开接口；需要隔离外部 I/O（文件、网络、子进程）时，请通过参数注入轻量内存替身（Fake）或仅替换外部依赖（见 docs/adr/0012-code-standards-layout-docs.md）。",
      noDynamicMockTarget:
        "测试中禁止向 {{api}} 传入无法静态判定的模块路径，以免绕过「不准替换项目自己的模块」检查。请改为依赖注入，或仅对明确的外部包字面量使用（见 docs/adr/0012-code-standards-layout-docs.md）。",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const apiName = getMockApiName(node.callee);
        if (apiName === null) {
          return;
        }
        const firstArg = node.arguments[0];
        if (firstArg === undefined || firstArg.type === AST_NODE_TYPES.SpreadElement) {
          context.report({
            node,
            messageId: "noDynamicMockTarget",
            data: { api: apiName },
          });
          return;
        }
        const unwrapped =
          firstArg.type === AST_NODE_TYPES.ImportExpression
            ? firstArg.source
            : firstArg;
        const staticTarget = extractStaticString(unwrapped);
        if (staticTarget === null) {
          context.report({
            node: firstArg,
            messageId: "noDynamicMockTarget",
            data: { api: apiName },
          });
          return;
        }
        if (isOwnModuleSpecifier(staticTarget)) {
          context.report({
            node: firstArg,
            messageId: "noMockOwnModule",
            data: { api: apiName, target: staticTarget },
          });
        }
      },
    };
  },
});
