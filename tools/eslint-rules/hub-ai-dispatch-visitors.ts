import {
  AST_NODE_TYPES,
  type ParserServicesWithTypeInformation,
  type TSESLint,
  type TSESTree,
} from "@typescript-eslint/utils";
import ts from "typescript";
import { getStaticMemberName } from "./ast-helpers.ts";
import {
  FORBIDDEN_HERDR_RPC_METHODS,
  HERDR_ACTIONS_FILE,
  HERDR_ACTION_FORBIDDEN_FNS,
  HERDR_CONN_ORIGINS,
  RESTRICTED_PORT_RULES,
  isAllowedAiDispatchLocation,
  isAllowedPracticeProcessCall,
  isBoardAgentsClientType,
  type AiDispatchAction,
  type RestrictedPortRule,
} from "./hub-ai-dispatch-checks.ts";
import {
  classifyChildProcessCall,
  inspectChildProcessArgs,
  isExecOnMachineForbidden,
  type ChildProcessBindings,
} from "./hub-ai-process-checks.ts";
import { isInTimerContext, type TimerReachability } from "./hub-ai-timer-graph.ts";
import {
  getEnclosingCallableNames,
  getSymbolDeclarationPaths,
  resolveAliasedSymbol,
  typeHasMemberFromFiles,
  typeMatchesOrigin,
  unwrapExpression,
} from "./hub-boundary-helpers.ts";
import {
  getMemberKeyResolution,
  getPatternPropertyKeyResolution,
  matchReflectionAccessCall,
  resolveObjectPatternType,
  resolveStaticStringValues,
  type StaticStringResolution,
} from "./hub-boundary-static-eval.ts";

export type AiDispatchMessageId =
  | "unauthorizedAiDispatch"
  | "timerAiDispatch"
  | "dynamicRestrictedAccess"
  | "dynamicHerdrRpc"
  | "directProcessAiLaunch"
  | "nonOwnerProcedureAccess";

export interface AiDispatchEvalContext {
  readonly context: Readonly<TSESLint.RuleContext<AiDispatchMessageId, []>>;
  readonly services: ParserServicesWithTypeInformation;
  readonly checker: ts.TypeChecker;
  readonly relPath: string;
  readonly timerReachability: TimerReachability;
  readonly cpBindings: ChildProcessBindings;
}

function matchRestrictedPort(type: ts.Type, checker: ts.TypeChecker): RestrictedPortRule | null {
  for (const rule of RESTRICTED_PORT_RULES) {
    const byOrigin = rule.origins.length > 0 && typeMatchesOrigin(type, checker, rule.origins);
    const byMember = typeHasMemberFromFiles(
      type,
      checker,
      new Set(rule.forbiddenMembers.keys()),
      rule.originFiles,
    );
    if (byOrigin || byMember) return rule;
  }
  return null;
}

export function reportActionIfForbidden(
  env: AiDispatchEvalContext,
  node: TSESTree.Node,
  action: AiDispatchAction,
): void {
  if (isInTimerContext(node, env.timerReachability)) {
    env.context.report({ node, messageId: "timerAiDispatch", data: { action } });
    return;
  }
  if (!isAllowedAiDispatchLocation(action, env.relPath, node)) {
    env.context.report({ node, messageId: "unauthorizedAiDispatch", data: { action } });
  }
}

function checkKeyAgainstPort(
  env: AiDispatchEvalContext,
  node: TSESTree.Node,
  portRule: RestrictedPortRule,
  keyRes: StaticStringResolution,
): void {
  if (keyRes.kind === "dynamic") {
    env.context.report({ node, messageId: "dynamicRestrictedAccess", data: { target: portRule.label } });
    return;
  }
  for (const key of keyRes.values) {
    const action = portRule.forbiddenMembers.get(key);
    if (action !== undefined) reportActionIfForbidden(env, node, action);
  }
}

function checkBoardKeyResolution(
  env: AiDispatchEvalContext,
  node: TSESTree.Node,
  keyRes: StaticStringResolution,
): void {
  if (keyRes.kind === "dynamic") {
    env.context.report({ node, messageId: "dynamicRestrictedAccess", data: { target: "board.agents" } });
    return;
  }
  if (keyRes.values.includes("sendMessage")) {
    reportActionIfForbidden(env, node, "board.sendMessage");
  }
}

function checkHerdrRpcMethodArg(
  env: AiDispatchEvalContext,
  node: TSESTree.CallExpression,
  methodArg: TSESTree.CallExpressionArgument | undefined,
): void {
  if (methodArg === undefined || methodArg.type === AST_NODE_TYPES.SpreadElement) {
    env.context.report({ node, messageId: "dynamicHerdrRpc" });
    return;
  }
  const resolved = resolveStaticStringValues(methodArg, env.services, env.checker);
  if (resolved.kind === "dynamic") {
    env.context.report({ node: methodArg, messageId: "dynamicHerdrRpc" });
    return;
  }
  for (const method of resolved.values) {
    if (FORBIDDEN_HERDR_RPC_METHODS.has(method)) {
      reportActionIfForbidden(env, node, method === "terminal.send" ? "terminal.send" : "terminal.run");
    }
  }
}

function checkHerdrConnectionCall(env: AiDispatchEvalContext, node: TSESTree.CallExpression): void {
  const callee = unwrapExpression(node.callee);
  if (
    callee.type === AST_NODE_TYPES.Identifier &&
    callee.name === "callOnDedicatedConnection" &&
    env.relPath.endsWith(HERDR_ACTIONS_FILE)
  ) {
    checkHerdrRpcMethodArg(env, node, node.arguments[2]);
    return;
  }
  if (callee.type !== AST_NODE_TYPES.MemberExpression || getStaticMemberName(callee) !== "call") return;
  const objType = env.checker.getTypeAtLocation(env.services.esTreeNodeToTSNodeMap.get(callee.object));
  if (!typeMatchesOrigin(objType, env.checker, HERDR_CONN_ORIGINS)) return;
  if (env.relPath.endsWith(HERDR_ACTIONS_FILE) && getEnclosingCallableNames(node)[0] === "callOnDedicatedConnection") {
    return;
  }
  checkHerdrRpcMethodArg(env, node, node.arguments[0]);
}

function checkCliProcedureTupleCall(env: AiDispatchEvalContext, node: TSESTree.CallExpression): void {
  if (!env.relPath.startsWith("apps/cli/")) return;
  for (const arg of node.arguments) {
    if (arg.type !== AST_NODE_TYPES.ArrayExpression || arg.elements.length !== 2) continue;
    const [first, second] = arg.elements;
    if (
      first === null || second === null || first === undefined || second === undefined ||
      first.type === AST_NODE_TYPES.SpreadElement || second.type === AST_NODE_TYPES.SpreadElement
    ) {
      continue;
    }
    const nsRes = resolveStaticStringValues(first, env.services, env.checker);
    const procRes = resolveStaticStringValues(second, env.services, env.checker);
    if (nsRes.kind !== "known" || !nsRes.values.includes("agents") || procRes.kind !== "known") continue;
    if (procRes.values.includes("launch")) reportActionIfForbidden(env, node, "cli.launch");
    if (procRes.values.includes("sendMessage")) reportActionIfForbidden(env, node, "agentAction.sendMessage");
  }
}

function checkReflectionCall(env: AiDispatchEvalContext, node: TSESTree.CallExpression): void {
  const match = matchReflectionAccessCall(node);
  if (match === null) return;
  const target = unwrapExpression(match.targetArg);
  if (target.type === AST_NODE_TYPES.Identifier && env.cpBindings.namespaces.has(target.name)) {
    env.context.report({ node, messageId: "dynamicRestrictedAccess", data: { target: "child_process" } });
    return;
  }
  const targetType = env.checker.getTypeAtLocation(env.services.esTreeNodeToTSNodeMap.get(target));
  if (typeMatchesOrigin(targetType, env.checker, HERDR_CONN_ORIGINS)) {
    env.context.report({ node, messageId: "dynamicRestrictedAccess", data: { target: "HerdrConnection" } });
    return;
  }
  const portRule = matchRestrictedPort(targetType, env.checker);
  if (portRule === null) return;
  if (match.kind === "enumerate" || match.keyArg === null) {
    env.context.report({ node, messageId: "dynamicRestrictedAccess", data: { target: portRule.label } });
    return;
  }
  checkKeyAgainstPort(env, node, portRule, resolveStaticStringValues(match.keyArg, env.services, env.checker));
}

function checkChildProcessInvocation(env: AiDispatchEvalContext, node: TSESTree.CallExpression): void {
  const cpKind = classifyChildProcessCall(node, env.cpBindings, env.services, env.checker);
  if (cpKind === null) return;
  if (cpKind === "dynamic") {
    env.context.report({ node, messageId: "dynamicRestrictedAccess", data: { target: "child_process" } });
    return;
  }
  if (!inspectChildProcessArgs(cpKind, node, env.services, env.checker)) return;
  if (isInTimerContext(node, env.timerReachability)) {
    env.context.report({ node, messageId: "timerAiDispatch", data: { action: "child_process" } });
    return;
  }
  if (!isAllowedPracticeProcessCall(env.relPath, node)) {
    env.context.report({ node, messageId: "directProcessAiLaunch" });
  }
}

export function isHerdrActionExportRef(
  env: AiDispatchEvalContext,
  node: TSESTree.Node,
): AiDispatchAction | null {
  const sym = resolveAliasedSymbol(env.checker.getSymbolAtLocation(env.services.esTreeNodeToTSNodeMap.get(node)), env.checker);
  if (sym === undefined || !HERDR_ACTION_FORBIDDEN_FNS.has(sym.getName())) return null;
  if (!getSymbolDeclarationPaths(sym, env.checker).some((p) => p.endsWith(HERDR_ACTIONS_FILE))) return null;
  return sym.getName() === "callSendToTerminal" ? "callSendToTerminal" : "callRunTerminal";
}

export function checkDispatchMemberExpression(
  env: AiDispatchEvalContext,
  node: TSESTree.MemberExpression,
): void {
  const unwrappedObj = unwrapExpression(node.object);
  if (
    unwrappedObj.type === AST_NODE_TYPES.Identifier &&
    env.cpBindings.namespaces.has(unwrappedObj.name) &&
    node.computed &&
    getMemberKeyResolution(node, env.services, env.checker).kind === "dynamic"
  ) {
    env.context.report({ node, messageId: "dynamicRestrictedAccess", data: { target: "child_process" } });
    return;
  }
  const objType = env.checker.getTypeAtLocation(env.services.esTreeNodeToTSNodeMap.get(unwrappedObj));
  if (env.relPath.startsWith("apps/board/") && isBoardAgentsClientType(objType, env.checker)) {
    checkBoardKeyResolution(env, node, getMemberKeyResolution(node, env.services, env.checker));
    return;
  }
  if (
    typeMatchesOrigin(objType, env.checker, HERDR_CONN_ORIGINS) &&
    node.computed &&
    getMemberKeyResolution(node, env.services, env.checker).kind === "dynamic"
  ) {
    env.context.report({ node, messageId: "dynamicRestrictedAccess", data: { target: "HerdrConnection" } });
    return;
  }
  const portRule = matchRestrictedPort(objType, env.checker);
  if (portRule !== null) {
    checkKeyAgainstPort(env, node, portRule, getMemberKeyResolution(node, env.services, env.checker));
  }
}

export function checkDispatchObjectPattern(
  env: AiDispatchEvalContext,
  node: TSESTree.ObjectPattern,
): void {
  const patternType = resolveObjectPatternType(node, env.services, env.checker);
  if (patternType === null) return;
  if (env.relPath.startsWith("apps/board/") && isBoardAgentsClientType(patternType, env.checker)) {
    for (const prop of node.properties) {
      if (prop.type === AST_NODE_TYPES.Property) {
        checkBoardKeyResolution(env, prop, getPatternPropertyKeyResolution(prop, env.services, env.checker));
      }
    }
    return;
  }
  const portRule = matchRestrictedPort(patternType, env.checker);
  if (portRule === null) return;
  for (const prop of node.properties) {
    if (prop.type === AST_NODE_TYPES.Property) {
      checkKeyAgainstPort(env, prop, portRule, getPatternPropertyKeyResolution(prop, env.services, env.checker));
    }
  }
}

export function checkDispatchCallExpression(
  env: AiDispatchEvalContext,
  node: TSESTree.CallExpression,
): void {
  checkReflectionCall(env, node);
  checkHerdrConnectionCall(env, node);
  checkChildProcessInvocation(env, node);
  checkCliProcedureTupleCall(env, node);
  if (!isExecOnMachineForbidden(node, env.services, env.checker)) return;
  if (isInTimerContext(node, env.timerReachability)) {
    env.context.report({ node, messageId: "timerAiDispatch", data: { action: "execOnMachine" } });
  } else {
    env.context.report({ node, messageId: "directProcessAiLaunch" });
  }
}
