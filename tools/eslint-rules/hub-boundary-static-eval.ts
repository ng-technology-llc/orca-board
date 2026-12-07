import {
  AST_NODE_TYPES,
  type ParserServicesWithTypeInformation,
  type TSESTree,
} from "@typescript-eslint/utils";
import ts from "typescript";
import { GLOBAL_ROOTS, getObjectPropertyName, getStaticMemberName } from "./ast-helpers.ts";
import { unwrapExpression } from "./hub-boundary-helpers.ts";

export type StaticStringResolution =
  | { readonly kind: "known"; readonly values: readonly string[] }
  | { readonly kind: "dynamic" };

export interface ReflectionAccessMatch {
  readonly kind: "keyed" | "enumerate";
  readonly targetArg: TSESTree.Expression;
  readonly keyArg: TSESTree.Expression | null;
}

const MAX_COMBINED_VALUES = 16;
const REFLECT_KEYED_METHODS = new Set(["get", "getOwnPropertyDescriptor"]);
const OBJECT_KEYED_METHODS = new Set(["getOwnPropertyDescriptor"]);
const OBJECT_ENUMERATE_METHODS = new Set([
  "values",
  "entries",
  "getOwnPropertyDescriptors",
]);

function collectStringLiteralsFromType(type: ts.Type, out: Set<string>): boolean {
  if ((type.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Never)) !== 0) {
    return true;
  }
  if (type.isStringLiteral()) {
    out.add(type.value);
    return true;
  }
  if (type.isUnion()) {
    return type.types.every((member) => collectStringLiteralsFromType(member, out));
  }
  return false;
}

function combineStringSets(
  left: readonly string[],
  right: readonly string[],
): StaticStringResolution {
  if (left.length * right.length > MAX_COMBINED_VALUES) {
    return { kind: "dynamic" };
  }
  const combined: string[] = [];
  for (const l of left) {
    for (const r of right) {
      combined.push(l + r);
    }
  }
  return { kind: "known", values: combined };
}

function resolveTemplateStaticStrings(
  node: TSESTree.TemplateLiteral,
  services: ParserServicesWithTypeInformation,
  checker: ts.TypeChecker,
): StaticStringResolution {
  let acc: readonly string[] = [node.quasis[0]?.value.cooked ?? ""];
  for (let i = 0; i < node.expressions.length; i += 1) {
    const expr = node.expressions[i];
    const quasi = node.quasis[i + 1]?.value.cooked ?? "";
    if (expr === undefined) return { kind: "dynamic" };
    const resolved = resolveStaticStringValues(expr, services, checker);
    if (resolved.kind === "dynamic") return { kind: "dynamic" };
    const joined = combineStringSets(acc, resolved.values);
    if (joined.kind === "dynamic") return { kind: "dynamic" };
    acc = joined.values.map((item) => item + quasi);
  }
  return { kind: "known", values: acc };
}

export function resolveStaticStringValues(
  node: TSESTree.Node,
  services: ParserServicesWithTypeInformation,
  checker: ts.TypeChecker,
): StaticStringResolution {
  if (node.type === AST_NODE_TYPES.Literal && typeof node.value === "string") {
    return { kind: "known", values: [node.value] };
  }
  if (node.type === AST_NODE_TYPES.TemplateLiteral) {
    return resolveTemplateStaticStrings(node, services, checker);
  }
  if (node.type === AST_NODE_TYPES.BinaryExpression && node.operator === "+") {
    const left = resolveStaticStringValues(node.left, services, checker);
    const right = resolveStaticStringValues(node.right, services, checker);
    if (left.kind === "known" && right.kind === "known") {
      return combineStringSets(left.values, right.values);
    }
    return { kind: "dynamic" };
  }
  const tsNode = services.esTreeNodeToTSNodeMap.get(node);
  const literals = new Set<string>();
  if (collectStringLiteralsFromType(checker.getTypeAtLocation(tsNode), literals) && literals.size > 0) {
    return { kind: "known", values: [...literals] };
  }
  return { kind: "dynamic" };
}

export function getMemberKeyResolution(
  node: TSESTree.MemberExpression,
  services: ParserServicesWithTypeInformation,
  checker: ts.TypeChecker,
): StaticStringResolution {
  const direct = getStaticMemberName(node);
  if (direct !== null) {
    return { kind: "known", values: [direct] };
  }
  return node.computed
    ? resolveStaticStringValues(node.property, services, checker)
    : { kind: "dynamic" };
}

export function getPatternPropertyKeyResolution(
  prop: TSESTree.Property,
  services: ParserServicesWithTypeInformation,
  checker: ts.TypeChecker,
): StaticStringResolution {
  const direct = getObjectPropertyName(prop);
  if (direct !== null) {
    return { kind: "known", values: [direct] };
  }
  return prop.computed
    ? resolveStaticStringValues(prop.key, services, checker)
    : { kind: "dynamic" };
}

export function resolveObjectPatternType(
  pattern: TSESTree.ObjectPattern,
  services: ParserServicesWithTypeInformation,
  checker: ts.TypeChecker,
): ts.Type | null {
  const tsNode = services.esTreeNodeToTSNodeMap.get(pattern);
  const patternType = checker.getTypeAtLocation(tsNode);
  if ((patternType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) === 0) {
    return patternType;
  }
  const parent = pattern.parent;
  if (parent.type === AST_NODE_TYPES.VariableDeclarator && parent.init !== null) {
    return checker.getTypeAtLocation(services.esTreeNodeToTSNodeMap.get(parent.init));
  }
  if (parent.type === AST_NODE_TYPES.AssignmentExpression) {
    return checker.getTypeAtLocation(services.esTreeNodeToTSNodeMap.get(parent.right));
  }
  return null;
}

function isGlobalObjectMethod(
  callee: TSESTree.Expression,
  objectName: string,
  methodNames: ReadonlySet<string>,
): boolean {
  const unwrapped = unwrapExpression(callee);
  if (unwrapped.type !== AST_NODE_TYPES.MemberExpression) return false;
  const member = getStaticMemberName(unwrapped);
  if (member === null || !methodNames.has(member)) return false;
  const obj = unwrapExpression(unwrapped.object);
  if (obj.type === AST_NODE_TYPES.Identifier) {
    return obj.name === objectName;
  }
  return (
    obj.type === AST_NODE_TYPES.MemberExpression &&
    obj.object.type === AST_NODE_TYPES.Identifier &&
    GLOBAL_ROOTS.has(obj.object.name) &&
    getStaticMemberName(obj) === objectName
  );
}

export function matchReflectionAccessCall(
  node: TSESTree.CallExpression,
): ReflectionAccessMatch | null {
  const first = node.arguments[0];
  if (first === undefined || first.type === AST_NODE_TYPES.SpreadElement) return null;
  if (
    isGlobalObjectMethod(node.callee, "Reflect", REFLECT_KEYED_METHODS) ||
    isGlobalObjectMethod(node.callee, "Object", OBJECT_KEYED_METHODS)
  ) {
    const second = node.arguments[1];
    if (second === undefined || second.type === AST_NODE_TYPES.SpreadElement) return null;
    return { kind: "keyed", targetArg: first, keyArg: second };
  }
  if (isGlobalObjectMethod(node.callee, "Object", OBJECT_ENUMERATE_METHODS)) {
    return { kind: "enumerate", targetArg: first, keyArg: null };
  }
  return null;
}
