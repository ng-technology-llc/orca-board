import {
  AST_NODE_TYPES,
  type ParserServicesWithTypeInformation,
  type TSESTree,
} from "@typescript-eslint/utils";
import ts from "typescript";
import { getObjectPropertyName, getStaticMemberName } from "./ast-helpers.ts";
import {
  getEnclosingCallableNames,
  unwrapExpression,
  type TypeOriginSpec,
} from "./hub-boundary-helpers.ts";

export const HERDR_ACTIONS_FILE = "apps/server/src/adapters/herdr-actions.ts";
export const HERDR_CLIENT_FILE = "apps/server/src/adapters/herdr-client.ts";
const HERDR_TYPES_FILE = "apps/server/src/adapters/herdr-types.ts";
const HERDR_CONN_FILE = "apps/server/src/adapters/herdr-connection.ts";
const HUB_TYPES_FILE = "apps/server/src/service/hub/hub-types.ts";
const AGENT_ACTION_FILE = "apps/server/src/service/agent-action-service.ts";
const AGENT_LAUNCH_FILE = "apps/server/src/service/agent-launch-service.ts";

export const HERDR_CLIENT_ORIGINS: readonly TypeOriginSpec[] = [
  { fileSuffix: HERDR_TYPES_FILE, symbolName: "HerdrClientPort" },
  { fileSuffix: HERDR_CLIENT_FILE, symbolName: "HerdrClientImpl" },
];

export const HERDR_CONN_ORIGINS: readonly TypeOriginSpec[] = [
  { fileSuffix: HERDR_CONN_FILE, symbolName: "HerdrConnection" },
];

const HUB_RUNTIME_ORIGINS: readonly TypeOriginSpec[] = [
  { fileSuffix: HUB_TYPES_FILE, symbolName: "HubRoleRuntimePort" },
];

const AGENT_ACTION_ORIGINS: readonly TypeOriginSpec[] = [
  { fileSuffix: AGENT_ACTION_FILE, symbolName: "AgentActionService" },
  { fileSuffix: AGENT_ACTION_FILE, symbolName: "AgentActionServiceImpl" },
];

const AGENT_LAUNCH_ORIGINS: readonly TypeOriginSpec[] = [
  { fileSuffix: AGENT_LAUNCH_FILE, symbolName: "AgentLaunchService" },
  { fileSuffix: AGENT_LAUNCH_FILE, symbolName: "AgentLaunchServiceImpl" },
];

export const FORBIDDEN_HERDR_RPC_METHODS: ReadonlySet<string> = new Set([
  "terminal.send",
  "terminal.run",
]);

export const HERDR_ACTION_FORBIDDEN_FNS: ReadonlySet<string> = new Set([
  "callSendToTerminal",
  "callRunTerminal",
]);

export type AiDispatchAction =
  | "terminal.send"
  | "terminal.run"
  | "callSendToTerminal"
  | "callRunTerminal"
  | "sendToTerminal"
  | "runTerminal"
  | "dispatchWake"
  | "respawnLostRole"
  | "agentAction.sendMessage"
  | "agentLaunch.launchAgent"
  | "board.sendMessage"
  | "cli.launch";

export interface RestrictedPortRule {
  readonly label: string;
  readonly origins: readonly TypeOriginSpec[];
  readonly originFiles: readonly string[];
  readonly forbiddenMembers: ReadonlyMap<string, AiDispatchAction>;
}

export const RESTRICTED_PORT_RULES: readonly RestrictedPortRule[] = [
  {
    label: "HerdrClientPort",
    origins: HERDR_CLIENT_ORIGINS,
    originFiles: [HERDR_TYPES_FILE, HERDR_CLIENT_FILE],
    forbiddenMembers: new Map<string, AiDispatchAction>([
      ["sendToTerminal", "sendToTerminal"],
      ["runTerminal", "runTerminal"],
    ]),
  },
  {
    label: "HubRoleRuntimePort",
    origins: HUB_RUNTIME_ORIGINS,
    originFiles: [HUB_TYPES_FILE],
    forbiddenMembers: new Map<string, AiDispatchAction>([
      ["dispatchWake", "dispatchWake"],
      ["respawnLostRole", "respawnLostRole"],
    ]),
  },
  {
    label: "AgentActionService",
    origins: AGENT_ACTION_ORIGINS,
    originFiles: [AGENT_ACTION_FILE],
    forbiddenMembers: new Map<string, AiDispatchAction>([
      ["sendMessage", "agentAction.sendMessage"],
    ]),
  },
  {
    label: "AgentLaunchService",
    origins: AGENT_LAUNCH_ORIGINS,
    originFiles: [AGENT_LAUNCH_FILE],
    forbiddenMembers: new Map<string, AiDispatchAction>([
      ["launchAgent", "agentLaunch.launchAgent"],
    ]),
  },
  {
    label: "herdr-actions",
    origins: [],
    originFiles: [HERDR_ACTIONS_FILE],
    forbiddenMembers: new Map<string, AiDispatchAction>([
      ["callSendToTerminal", "callSendToTerminal"],
      ["callRunTerminal", "callRunTerminal"],
    ]),
  },
];

function matchesOrpcAgentHandlerCall(
  callNode: TSESTree.CallExpression,
  procedureName: "sendMessage" | "launch",
): boolean {
  const callee = unwrapExpression(callNode.callee);
  if (callee.type !== AST_NODE_TYPES.MemberExpression || getStaticMemberName(callee) !== "handler") {
    return false;
  }
  const procExpr = unwrapExpression(callee.object);
  if (procExpr.type !== AST_NODE_TYPES.MemberExpression || getStaticMemberName(procExpr) !== procedureName) {
    return false;
  }
  const nsExpr = unwrapExpression(procExpr.object);
  return nsExpr.type === AST_NODE_TYPES.MemberExpression && getStaticMemberName(nsExpr) === "agents";
}

function isInsideOrpcAgentHandler(
  node: TSESTree.Node,
  procedureName: "sendMessage" | "launch",
): boolean {
  let current: TSESTree.Node | undefined = node.parent;
  while (current !== undefined) {
    if (current.type === AST_NODE_TYPES.Program) break;
    const parent = current.parent;
    const isFnNode =
      current.type === AST_NODE_TYPES.ArrowFunctionExpression ||
      current.type === AST_NODE_TYPES.FunctionExpression;
    if (
      isFnNode &&
      parent.type === AST_NODE_TYPES.CallExpression &&
      parent.arguments[0] === current &&
      matchesOrpcAgentHandlerCall(parent, procedureName)
    ) {
      return true;
    }
    current = parent;
  }
  return false;
}

export function isAllowedAiDispatchLocation(
  action: AiDispatchAction,
  relPath: string,
  node: TSESTree.Node,
): boolean {
  const callables = getEnclosingCallableNames(node);
  const nearest = callables[0];
  switch (action) {
    case "terminal.send":
      return relPath.endsWith(HERDR_ACTIONS_FILE) && nearest === "callSendToTerminal";
    case "terminal.run":
      return relPath.endsWith(HERDR_ACTIONS_FILE) && nearest === "callRunTerminal";
    case "callSendToTerminal":
      return relPath.endsWith(HERDR_CLIENT_FILE) && nearest === "sendToTerminal";
    case "callRunTerminal":
      return relPath.endsWith(HERDR_CLIENT_FILE) && nearest === "runTerminal";
    case "sendToTerminal":
      return relPath.endsWith(AGENT_ACTION_FILE) && nearest === "sendMessage";
    case "runTerminal":
      return relPath.endsWith(AGENT_LAUNCH_FILE) && nearest === "launchAgent";
    case "dispatchWake":
      return relPath.endsWith("apps/server/src/service/hub/hub-executor-wake.ts") && nearest === "executeWakeSlot";
    case "respawnLostRole":
      return relPath.endsWith("apps/server/src/service/hub/hub-executor-actions.ts") && nearest === "executeRespawnRoleAction";
    case "agentAction.sendMessage":
      return relPath.endsWith("apps/server/src/api/orpc-router.ts") && isInsideOrpcAgentHandler(node, "sendMessage");
    case "agentLaunch.launchAgent":
      return relPath.endsWith("apps/server/src/api/orpc-router.ts") && isInsideOrpcAgentHandler(node, "launch");
    case "board.sendMessage":
      return relPath.endsWith("apps/board/src/use-composer.ts") && callables.includes("useSendMessageMutation");
    case "cli.launch":
      return relPath.endsWith("apps/cli/src/run-command.ts") && nearest === "executeRunCommand";
  }
}

export function isAllowedPracticeProcessCall(
  relPath: string,
  node: TSESTree.Node,
): boolean {
  if (!relPath.endsWith("apps/cli/src/practice/hc-driver.ts")) return false;
  const nearest = getEnclosingCallableNames(node)[0];
  return nearest === "execIsolatedHc" || nearest === "execClaudePurge";
}

function isStringLiteralOwnerOnly(type: ts.Type): boolean {
  if (type.isStringLiteral()) return type.value === "owner";
  if (type.isUnion()) {
    return type.types.length > 0 && type.types.every((part) => isStringLiteralOwnerOnly(part));
  }
  return false;
}

function isOwnerOnlyIdentitiesType(type: ts.Type, checker: ts.TypeChecker): boolean {
  if (!checker.isTupleType(type) && !checker.isArrayType(type)) return false;
  const elemType = type.getNumberIndexType();
  return elemType !== undefined && isStringLiteralOwnerOnly(elemType);
}

export function isOwnerOnlyAccessConfig(
  optionsObj: TSESTree.ObjectExpression,
  services: ParserServicesWithTypeInformation,
  checker: ts.TypeChecker,
): boolean {
  const accessProp = optionsObj.properties.find(
    (prop): prop is TSESTree.Property =>
      prop.type === AST_NODE_TYPES.Property && getObjectPropertyName(prop) === "access",
  );
  if (accessProp === undefined) return false;
  const tsAccess = services.esTreeNodeToTSNodeMap.get(accessProp.value);
  const accessType = checker.getTypeAtLocation(tsAccess);
  const authProp = checker.getPropertyOfType(accessType, "auth");
  const idsProp = checker.getPropertyOfType(accessType, "allowedIdentities");
  if (authProp === undefined || idsProp === undefined) return false;
  const authType = checker.getTypeOfSymbolAtLocation(authProp, tsAccess);
  if (!authType.isStringLiteral() || authType.value !== "bearer") return false;
  const idsType = checker.getTypeOfSymbolAtLocation(idsProp, tsAccess);
  return isOwnerOnlyIdentitiesType(idsType, checker);
}

export function isProtectedOwnerProcedureDecl(
  relPath: string,
  declarator: TSESTree.VariableDeclarator,
): boolean {
  if (declarator.id.type !== AST_NODE_TYPES.Identifier) return false;
  if (relPath.endsWith("packages/contract/src/segment3-contract.ts")) {
    return declarator.id.name === "sendAgentMessageProcedure";
  }
  if (relPath.endsWith("packages/contract/src/segment5-contract.ts")) {
    return declarator.id.name === "launchAgentProcedure";
  }
  return false;
}

export function isBoardAgentsClientType(type: ts.Type, checker: ts.TypeChecker): boolean {
  if (checker.isArrayType(type) || checker.isTupleType(type)) return false;
  return checker.getPropertyOfType(type, "sendMessage") !== undefined;
}
