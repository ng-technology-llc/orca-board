import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";

export const GLOBAL_ROOTS: ReadonlySet<string> = new Set([
  "globalThis",
  "window",
  "self",
  "global",
]);

const TEST_ROOT_NAMES: ReadonlySet<string> = new Set([
  "it",
  "test",
  "describe",
  "suite",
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

export function extractStaticString(node: TSESTree.Node): string | null {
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

export function isViSetConfigCallee(callee: TSESTree.Expression): boolean {
  if (callee.type !== AST_NODE_TYPES.MemberExpression) {
    return false;
  }
  return (
    callee.object.type === AST_NODE_TYPES.Identifier &&
    (callee.object.name === "vi" || callee.object.name === "vitest") &&
    getStaticMemberName(callee) === "setConfig"
  );
}

export function isTestBlockCallee(callee: TSESTree.Expression): boolean {
  if (callee.type === AST_NODE_TYPES.Identifier) {
    return TEST_ROOT_NAMES.has(callee.name);
  }
  if (callee.type === AST_NODE_TYPES.CallExpression) {
    return isTestBlockCallee(callee.callee);
  }
  if (callee.type === AST_NODE_TYPES.MemberExpression) {
    return isTestBlockCallee(callee.object);
  }
  return false;
}
