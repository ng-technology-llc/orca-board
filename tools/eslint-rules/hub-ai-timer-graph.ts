import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import { GLOBAL_ROOTS, getObjectPropertyName, getStaticMemberName } from "./ast-helpers.ts";
import {
  getEnclosingCallableNames,
  unwrapExpression,
  walkAstSubtree,
} from "./hub-boundary-helpers.ts";

const TIMER_GLOBAL_NAMES: ReadonlySet<string> = new Set([
  "setInterval",
  "setTimeout",
]);

export interface TimerReachability {
  readonly callbackNodes: ReadonlySet<TSESTree.Node>;
  readonly reachableNames: ReadonlySet<string>;
}

function isTimerFunctionExpr(
  expr: TSESTree.Expression,
  timerAliases: ReadonlySet<string>,
): boolean {
  const node = unwrapExpression(expr);
  if (node.type === AST_NODE_TYPES.Identifier) {
    return TIMER_GLOBAL_NAMES.has(node.name) || timerAliases.has(node.name);
  }
  if (
    node.type === AST_NODE_TYPES.MemberExpression &&
    node.object.type === AST_NODE_TYPES.Identifier &&
    GLOBAL_ROOTS.has(node.object.name)
  ) {
    const member = getStaticMemberName(node);
    return member !== null && TIMER_GLOBAL_NAMES.has(member);
  }
  return false;
}

function collectPatternTimerAliases(
  pattern: TSESTree.ObjectPattern,
  aliases: Set<string>,
): void {
  for (const prop of pattern.properties) {
    if (prop.type !== AST_NODE_TYPES.Property) continue;
    const propName = getObjectPropertyName(prop);
    if (
      propName !== null &&
      TIMER_GLOBAL_NAMES.has(propName) &&
      prop.value.type === AST_NODE_TYPES.Identifier
    ) {
      aliases.add(prop.value.name);
    }
  }
}

function collectTimerAliases(program: TSESTree.Program): Set<string> {
  const aliases = new Set<string>();
  walkAstSubtree(program, (node) => {
    if (node.type !== AST_NODE_TYPES.VariableDeclarator || node.init === null) return;
    if (node.id.type === AST_NODE_TYPES.Identifier && isTimerFunctionExpr(node.init, aliases)) {
      aliases.add(node.id.name);
      return;
    }
    if (
      node.id.type === AST_NODE_TYPES.ObjectPattern &&
      node.init.type === AST_NODE_TYPES.Identifier &&
      GLOBAL_ROOTS.has(node.init.name)
    ) {
      collectPatternTimerAliases(node.id, aliases);
    }
  });
  return aliases;
}

function extractCalledName(callee: TSESTree.Expression): string | null {
  const unwrapped = unwrapExpression(callee);
  if (unwrapped.type === AST_NODE_TYPES.Identifier) return unwrapped.name;
  if (
    unwrapped.type === AST_NODE_TYPES.MemberExpression &&
    unwrapped.object.type === AST_NODE_TYPES.ThisExpression
  ) {
    return getStaticMemberName(unwrapped);
  }
  return null;
}

function recordTimerArgTargets(
  arg: TSESTree.CallExpressionArgument | undefined,
  callbackNodes: Set<TSESTree.Node>,
  seedNames: Set<string>,
): void {
  if (arg === undefined || arg.type === AST_NODE_TYPES.SpreadElement) return;
  if (
    arg.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    arg.type === AST_NODE_TYPES.FunctionExpression
  ) {
    callbackNodes.add(arg);
    walkAstSubtree(arg.body, (inner) => {
      if (inner.type !== AST_NODE_TYPES.CallExpression) return;
      const called = extractCalledName(inner.callee);
      if (called !== null) seedNames.add(called);
    });
    return;
  }
  const directName = extractCalledName(arg);
  if (directName !== null) seedNames.add(directName);
}

function expandReachableNames(
  seedNames: ReadonlySet<string>,
  callGraph: ReadonlyMap<string, ReadonlySet<string>>,
): Set<string> {
  const reachable = new Set<string>(seedNames);
  const queue = [...seedNames];
  while (queue.length > 0) {
    const current = queue.pop();
    if (current === undefined) continue;
    const neighbors = callGraph.get(current);
    if (neighbors === undefined) continue;
    for (const next of neighbors) {
      if (!reachable.has(next)) {
        reachable.add(next);
        queue.push(next);
      }
    }
  }
  return reachable;
}

export function buildTimerReachability(program: TSESTree.Program): TimerReachability {
  const timerAliases = collectTimerAliases(program);
  const callbackNodes = new Set<TSESTree.Node>();
  const seedNames = new Set<string>();
  const callGraph = new Map<string, Set<string>>();

  walkAstSubtree(program, (node) => {
    if (node.type !== AST_NODE_TYPES.CallExpression) return;
    if (isTimerFunctionExpr(node.callee, timerAliases)) {
      recordTimerArgTargets(node.arguments[0], callbackNodes, seedNames);
      return;
    }
    const calleeName = extractCalledName(node.callee);
    if (calleeName === null) return;
    const caller = getEnclosingCallableNames(node)[0];
    if (caller === undefined) return;
    const targets = callGraph.get(caller) ?? new Set<string>();
    targets.add(calleeName);
    callGraph.set(caller, targets);
  });

  return {
    callbackNodes,
    reachableNames: expandReachableNames(seedNames, callGraph),
  };
}

export function isInTimerContext(
  node: TSESTree.Node,
  reachability: TimerReachability,
): boolean {
  let current: TSESTree.Node = node;
  while (current.type !== AST_NODE_TYPES.Program) {
    if (reachability.callbackNodes.has(current)) {
      return true;
    }
    current = current.parent;
  }
  return getEnclosingCallableNames(node).some((name) =>
    reachability.reachableNames.has(name),
  );
}
