import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";

export const GLOBAL_ROOTS: ReadonlySet<string> = new Set([
  "globalThis",
  "window",
  "self",
  "global",
]);

export function getStaticMemberName(node: TSESTree.MemberExpression): string | null {
  if (!node.computed && node.property.type === AST_NODE_TYPES.Identifier) {
    return node.property.name;
  }
  if (
    node.computed &&
    node.property.type === AST_NODE_TYPES.Literal &&
    typeof node.property.value === "string"
  ) {
    return node.property.value;
  }
  if (
    node.computed &&
    node.property.type === AST_NODE_TYPES.TemplateLiteral &&
    node.property.expressions.length === 0
  ) {
    return node.property.quasis[0]?.value.cooked ?? null;
  }
  return null;
}

export function getObjectPropertyName(prop: TSESTree.Property): string | null {
  if (!prop.computed && prop.key.type === AST_NODE_TYPES.Identifier) {
    return prop.key.name;
  }
  if (prop.key.type === AST_NODE_TYPES.Literal && typeof prop.key.value === "string") {
    return prop.key.value;
  }
  return null;
}
