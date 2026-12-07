import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import ts from "typescript";
import { getObjectPropertyName } from "./ast-helpers.ts";

export interface TypeOriginSpec {
  readonly fileSuffix: string;
  readonly symbolName: string;
}

const MAX_ALIAS_DEPTH = 16;

export function resolveRepoRelativePath(filePath: string): string {
  const normalized = filePath.replace(/\\/gu, "/");
  const match = /(?:^|\/)((?:apps|packages|tools)\/.+)$/u.exec(normalized);
  return match?.[1] ?? normalized;
}

export function unwrapExpression(node: TSESTree.Expression): TSESTree.Expression {
  if (
    node.type === AST_NODE_TYPES.ChainExpression ||
    node.type === AST_NODE_TYPES.TSNonNullExpression ||
    node.type === AST_NODE_TYPES.TSAsExpression ||
    node.type === AST_NODE_TYPES.TSTypeAssertion ||
    node.type === AST_NODE_TYPES.TSSatisfiesExpression
  ) {
    return unwrapExpression(node.expression);
  }
  return node;
}

export function resolveAliasedSymbol(
  symbol: ts.Symbol | undefined,
  checker: ts.TypeChecker,
): ts.Symbol | undefined {
  let current = symbol;
  for (let depth = 0; depth < MAX_ALIAS_DEPTH && current !== undefined; depth += 1) {
    if ((current.flags & ts.SymbolFlags.Alias) === 0) {
      return current;
    }
    const next = checker.getAliasedSymbol(current);
    if (next === current || next.name === "unknown") {
      return current;
    }
    current = next;
  }
  return current;
}

export function getSymbolDeclarationPaths(
  symbol: ts.Symbol | undefined,
  checker: ts.TypeChecker,
): readonly string[] {
  const resolved = resolveAliasedSymbol(symbol, checker);
  if (resolved === undefined) {
    return [];
  }
  const paths = new Set<string>();
  for (const decl of resolved.declarations ?? []) {
    paths.add(resolveRepoRelativePath(decl.getSourceFile().fileName));
  }
  if (resolved.valueDeclaration !== undefined) {
    paths.add(resolveRepoRelativePath(resolved.valueDeclaration.getSourceFile().fileName));
  }
  return [...paths];
}

function symbolMatchesOrigin(
  symbol: ts.Symbol | undefined,
  checker: ts.TypeChecker,
  specs: readonly TypeOriginSpec[],
): boolean {
  const resolved = resolveAliasedSymbol(symbol, checker);
  if (resolved === undefined) {
    return false;
  }
  const paths = getSymbolDeclarationPaths(resolved, checker);
  return specs.some(
    (spec) =>
      resolved.getName() === spec.symbolName &&
      paths.some((p) => p.endsWith(spec.fileSuffix)),
  );
}

function collectCompositeTypes(type: ts.Type, checker: ts.TypeChecker): readonly ts.Type[] {
  if (type.isUnionOrIntersection()) {
    return type.types;
  }
  if ((type.flags & ts.TypeFlags.TypeParameter) !== 0) {
    const constraint = checker.getBaseConstraintOfType(type);
    return constraint !== undefined ? [constraint] : [];
  }
  return type.getBaseTypes() ?? [];
}

export function typeMatchesOrigin(
  type: ts.Type,
  checker: ts.TypeChecker,
  specs: readonly TypeOriginSpec[],
  seen: Set<ts.Type> = new Set<ts.Type>(),
): boolean {
  if (seen.has(type)) {
    return false;
  }
  seen.add(type);
  if (
    symbolMatchesOrigin(type.getSymbol(), checker, specs) ||
    symbolMatchesOrigin(type.aliasSymbol, checker, specs)
  ) {
    return true;
  }
  for (const nextType of collectCompositeTypes(type, checker)) {
    if (typeMatchesOrigin(nextType, checker, specs, seen)) {
      return true;
    }
  }
  return false;
}

export function typeHasMemberFromFiles(
  type: ts.Type,
  checker: ts.TypeChecker,
  memberNames: ReadonlySet<string>,
  originFileSuffixes: readonly string[],
  seen: Set<ts.Type> = new Set<ts.Type>(),
): boolean {
  if (seen.has(type)) {
    return false;
  }
  seen.add(type);
  if (type.isUnionOrIntersection()) {
    return type.types.some((part) =>
      typeHasMemberFromFiles(part, checker, memberNames, originFileSuffixes, seen),
    );
  }
  if ((type.flags & ts.TypeFlags.TypeParameter) !== 0) {
    const constraint = checker.getBaseConstraintOfType(type);
    return (
      constraint !== undefined &&
      typeHasMemberFromFiles(constraint, checker, memberNames, originFileSuffixes, seen)
    );
  }
  for (const name of memberNames) {
    const prop = checker.getPropertyOfType(type, name);
    if (prop === undefined) continue;
    const paths = getSymbolDeclarationPaths(prop, checker);
    if (paths.some((p) => originFileSuffixes.some((suffix) => p.endsWith(suffix)))) {
      return true;
    }
  }
  return false;
}

function getFunctionLikeName(node: TSESTree.Node): string | null {
  if (node.type === AST_NODE_TYPES.FunctionDeclaration && node.id !== null) {
    return node.id.name;
  }
  if (node.type === AST_NODE_TYPES.MethodDefinition) {
    if (node.key.type === AST_NODE_TYPES.Identifier) return node.key.name;
    if (node.key.type === AST_NODE_TYPES.Literal && typeof node.key.value === "string") {
      return node.key.value;
    }
  }
  if (
    node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    node.type === AST_NODE_TYPES.FunctionExpression
  ) {
    const parent = node.parent;
    if (
      parent.type === AST_NODE_TYPES.VariableDeclarator &&
      parent.id.type === AST_NODE_TYPES.Identifier
    ) {
      return parent.id.name;
    }
    if (parent.type === AST_NODE_TYPES.Property) {
      return getObjectPropertyName(parent);
    }
  }
  return null;
}

export function getEnclosingCallableNames(node: TSESTree.Node): readonly string[] {
  const names: string[] = [];
  if (node.type === AST_NODE_TYPES.Program) {
    return names;
  }
  let current: TSESTree.Node = node.parent;
  while (current.type !== AST_NODE_TYPES.Program) {
    const name = getFunctionLikeName(current);
    if (name !== null) {
      names.push(name);
    }
    current = current.parent;
  }
  return names;
}

function isAstNode(value: unknown): value is TSESTree.Node {
  return (
    value !== null &&
    typeof value === "object" &&
    "type" in value &&
    typeof value.type === "string"
  );
}

function pushChildAstNodes(stack: TSESTree.Node[], value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isAstNode(item)) stack.push(item);
    }
    return;
  }
  if (isAstNode(value)) {
    stack.push(value);
  }
}

export function walkAstSubtree(
  root: TSESTree.Node,
  visitor: (node: TSESTree.Node) => void,
): void {
  const stack: TSESTree.Node[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) continue;
    visitor(current);
    for (const [key, value] of Object.entries(current)) {
      if (key === "parent") continue;
      pushChildAstNodes(stack, value);
    }
  }
}
