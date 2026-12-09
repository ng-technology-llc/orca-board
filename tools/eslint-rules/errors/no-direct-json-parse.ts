import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import {
  GLOBAL_ROOTS,
  getObjectPropertyName,
  getStaticMemberName,
} from "../core/ast-nodes.ts";
import { createOrcaRule } from "../core/rule-creator.ts";

type MessageId = "noDirectJsonParse";

function isJsonObjectExpr(node: TSESTree.Expression): boolean {
  if (node.type === AST_NODE_TYPES.Identifier) {
    return node.name === "JSON";
  }
  if (
    node.type === AST_NODE_TYPES.MemberExpression &&
    node.object.type === AST_NODE_TYPES.Identifier &&
    GLOBAL_ROOTS.has(node.object.name)
  ) {
    return getStaticMemberName(node) === "JSON";
  }
  return false;
}

export const noDirectJsonParseRule = createOrcaRule<[], MessageId>({
  name: "no-direct-json-parse",
  meta: {
    type: "problem",
    defaultOptions: [],
    docs: {
      description: "禁止直接调用或引用 JSON.parse，外部 JSON 数据必须经 Zod 入口校验",
    },
    schema: [],
    messages: {
      noDirectJsonParse:
        "禁止直接使用 JSON.parse（返回 any 且不做结构校验）。请改为从 @orca-board/contract 导入 parseJson(raw, schema)，配合 Zod schema 完成边界校验（见 docs/adr/0012-code-standards-layout-docs.md）。",
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (isJsonObjectExpr(node.object) && getStaticMemberName(node) === "parse") {
          context.report({ node, messageId: "noDirectJsonParse" });
        }
      },
      VariableDeclarator(node) {
        if (
          node.id.type !== AST_NODE_TYPES.ObjectPattern ||
          node.init === null ||
          !isJsonObjectExpr(node.init)
        ) {
          return;
        }
        for (const prop of node.id.properties) {
          if (
            prop.type === AST_NODE_TYPES.Property &&
            getObjectPropertyName(prop) === "parse"
          ) {
            context.report({ node: prop, messageId: "noDirectJsonParse" });
          }
        }
      },
    };
  },
});
