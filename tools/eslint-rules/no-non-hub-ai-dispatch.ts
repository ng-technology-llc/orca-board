import { AST_NODE_TYPES, ESLintUtils, type TSESTree } from "@typescript-eslint/utils";
import {
  HERDR_ACTIONS_FILE,
  HERDR_CLIENT_FILE,
  isOwnerOnlyAccessConfig,
  isProtectedOwnerProcedureDecl,
} from "./hub-ai-dispatch-checks.ts";
import {
  checkDispatchCallExpression,
  checkDispatchMemberExpression,
  checkDispatchObjectPattern,
  isHerdrActionExportRef,
  reportActionIfForbidden,
  type AiDispatchEvalContext,
  type AiDispatchMessageId,
} from "./hub-ai-dispatch-visitors.ts";
import { collectChildProcessBindings } from "./hub-ai-process-checks.ts";
import { buildTimerReachability } from "./hub-ai-timer-graph.ts";
import { resolveRepoRelativePath, unwrapExpression } from "./hub-boundary-helpers.ts";
import { createOrcaRule } from "./rule-creator.ts";

function findDefineProcedureObjectArg(expr: TSESTree.Expression): TSESTree.ObjectExpression | null {
  const unwrapped = unwrapExpression(expr);
  if (unwrapped.type !== AST_NODE_TYPES.CallExpression) return null;
  const callee = unwrapExpression(unwrapped.callee);
  if (callee.type === AST_NODE_TYPES.Identifier && callee.name === "defineProcedure") {
    const first = unwrapped.arguments[0];
    return first !== undefined && first.type === AST_NODE_TYPES.ObjectExpression ? first : null;
  }
  return callee.type === AST_NODE_TYPES.MemberExpression ? findDefineProcedureObjectArg(callee.object) : null;
}

function isValueReferenceIdentifier(node: TSESTree.Identifier): boolean {
  const parent = node.parent;
  if (
    parent.type === AST_NODE_TYPES.ImportSpecifier || parent.type === AST_NODE_TYPES.ImportDefaultSpecifier ||
    parent.type === AST_NODE_TYPES.ImportNamespaceSpecifier || parent.type === AST_NODE_TYPES.ExportSpecifier ||
    parent.type === AST_NODE_TYPES.FunctionDeclaration || parent.type === AST_NODE_TYPES.TSTypeReference ||
    parent.type === AST_NODE_TYPES.TSQualifiedName
  ) {
    return false;
  }
  if (parent.type === AST_NODE_TYPES.MemberExpression && parent.property === node && !parent.computed) return false;
  return !(parent.type === AST_NODE_TYPES.Property && parent.key === node && !parent.computed);
}

export const noNonHubAiDispatchRule = createOrcaRule<[], AiDispatchMessageId>({
  name: "no-non-hub-ai-dispatch",
  meta: {
    type: "problem",
    defaultOptions: [],
    docs: {
      description:
        "禁止除中枢执行器与按调用方核对的交办人合法出口外启动 AI、向 AI 终端发话或在定时回调内叫醒 AI（ADR 0007、0020）",
    },
    schema: [],
    messages: {
      unauthorizedAiDispatch:
        "禁止在非授权调用方访问或调用起 AI / 发话入口「{{action}}」（ADR 0007、0020）。业务层请向中枢写入事件，由中枢执行器统一对账与发话；交办人显式发话/手动起 AI 仅允许经 oRPC owner-only 路由（orpc-router.ts）进入 AgentActionService.sendMessage / AgentLaunchService.launchAgent。",
      timerAiDispatch:
        "禁止在 setInterval / setTimeout 定时回调（含同文件间接调用）中直接起 AI 或向 AI 终端发话「{{action}}」（ADR 0007 硬规矩）。定时闹钟只允许触发事实探测并写入事件，是否叫醒 AI 由中枢按事件与规则表决定。",
      dynamicRestrictedAccess:
        "禁止对受保护接口或模块「{{target}}」使用动态计算属性名、Reflect 或批量枚举反射访问（ADR 0020）。请改为显式静态属性名访问允许的只读方法。",
      dynamicHerdrRpc:
        "禁止向 HerdrConnection.call 传入无法静态确定的动态 RPC 方法名（ADR 0020）。请使用显式字面量常量方法名，终端发话与启动仅允许经受控适配入口封装。",
      directProcessAiLaunch:
        "禁止绕过中枢直接通过 child_process 或 execOnMachine 启动 AI 进程或执行 hc run / hc send / hc keys（ADR 0020）。请改走中枢执行器或交办人显式入口。",
      nonOwnerProcedureAccess:
        "交办人发话与手动起 AI 的接口定义（sendAgentMessageProcedure / launchAgentProcedure）必须严格限定 access.auth 为 \"bearer\" 且 allowedIdentities 仅包含 \"owner\"，禁止向 AI 角色开放（ADR 0018、0020）。",
    },
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context);
    const checker = services.program.getTypeChecker();
    const relPath = resolveRepoRelativePath(context.filename);
    let env: AiDispatchEvalContext | null = null;
    const getEnv = (): AiDispatchEvalContext => {
      if (env === null) throw new Error("no-non-hub-ai-dispatch visited node before Program");
      return env;
    };
    return {
      Program(program) {
        env = {
          context, services, checker, relPath,
          timerReachability: buildTimerReachability(program),
          cpBindings: collectChildProcessBindings(program),
        };
      },
      ImportSpecifier(node) {
        if (node.importKind === "type" || (node.parent.type === AST_NODE_TYPES.ImportDeclaration && node.parent.importKind === "type")) return;
        const action = isHerdrActionExportRef(getEnv(), node.imported);
        if (action !== null && !relPath.endsWith(HERDR_CLIENT_FILE)) {
          context.report({ node, messageId: "unauthorizedAiDispatch", data: { action } });
        }
      },
      Identifier(node) {
        if (relPath.endsWith(HERDR_ACTIONS_FILE) || !isValueReferenceIdentifier(node)) return;
        const action = isHerdrActionExportRef(getEnv(), node);
        if (action !== null) reportActionIfForbidden(getEnv(), node, action);
      },
      MemberExpression(node) { checkDispatchMemberExpression(getEnv(), node); },
      ObjectPattern(node) { checkDispatchObjectPattern(getEnv(), node); },
      CallExpression(node) { checkDispatchCallExpression(getEnv(), node); },
      VariableDeclarator(node) {
        if (!isProtectedOwnerProcedureDecl(relPath, node) || node.init === null) return;
        const objArg = findDefineProcedureObjectArg(node.init);
        if (objArg === null || !isOwnerOnlyAccessConfig(objArg, services, checker)) {
          context.report({ node, messageId: "nonOwnerProcedureAccess" });
        }
      },
    };
  },
});
