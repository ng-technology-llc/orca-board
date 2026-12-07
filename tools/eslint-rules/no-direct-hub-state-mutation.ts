import {
  AST_NODE_TYPES,
  ESLintUtils,
  type ParserServicesWithTypeInformation,
  type TSESLint,
  type TSESTree,
} from "@typescript-eslint/utils";
import ts from "typescript";
import { getStaticMemberName } from "./ast-helpers.ts";
import {
  getEnclosingCallableNames,
  resolveRepoRelativePath,
  typeHasMemberFromFiles,
  typeMatchesOrigin,
  unwrapExpression,
  type TypeOriginSpec,
} from "./hub-boundary-helpers.ts";
import {
  getMemberKeyResolution,
  getPatternPropertyKeyResolution,
  matchReflectionAccessCall,
  resolveObjectPatternType,
  resolveStaticStringValues,
  type StaticStringResolution,
} from "./hub-boundary-static-eval.ts";
import {
  HUB_EVENTS_REPO_FILE,
  SQL_EXEC_METHODS,
  inspectDatabaseMemberAccess,
  inspectSqlArgument,
  isDatabaseSyncType,
} from "./hub-state-sql-checks.ts";
import { createOrcaRule } from "./rule-creator.ts";

type MessageId =
  | "unauthorizedHubStateMutation"
  | "dynamicHubStoreAccess"
  | "directHubStateSqlMutation"
  | "dynamicHubStateSql";

type RuleContext = Readonly<TSESLint.RuleContext<MessageId, []>>;

const HUB_PORT_FILE = "apps/server/src/adapters/sqlite-hub-port.ts";
const HUB_STORE_FILE = "apps/server/src/adapters/sqlite-hub-store.ts";
const HUB_PROCESSOR_FILE = "apps/server/src/service/hub/hub-processor.ts";
const HUB_PROCESSOR_STATE_FILE = "apps/server/src/service/hub/hub-processor-state.ts";
const HUB_SERVICE_FILE = "apps/server/src/service/hub/hub-service.ts";
const HUB_SIM_CRASH_STORE_FILE = "apps/server/src/service/hub/hub-sim-crash-store.ts";

const HUB_STORE_ORIGINS: readonly TypeOriginSpec[] = [
  { fileSuffix: HUB_PORT_FILE, symbolName: "HubStoragePort" },
  { fileSuffix: HUB_STORE_FILE, symbolName: "SqliteHubRepo" },
  { fileSuffix: HUB_EVENTS_REPO_FILE, symbolName: "SqliteHubEventsRepo" },
];

const HUB_STORE_ORIGIN_FILES: readonly string[] = [
  HUB_PORT_FILE,
  HUB_STORE_FILE,
  HUB_EVENTS_REPO_FILE,
];

const MUTATION_METHODS: ReadonlySet<string> = new Set([
  "upsertWorkGroup",
  "setWorkGroupQueueHalted",
  "upsertSubTask",
  "upsertLiaison",
  "setLiaisonQueueHalted",
]);

const HUB_SERVICE_INIT_ALLOWLIST: ReadonlyMap<string, string> = new Map([
  ["initWorkGroup", "upsertWorkGroup"],
  ["initSubTask", "upsertSubTask"],
  ["initLiaison", "upsertLiaison"],
]);

interface StateCheckEnv {
  readonly context: RuleContext;
  readonly services: ParserServicesWithTypeInformation;
  readonly checker: ts.TypeChecker;
  readonly relPath: string;
}

function isHubStoreType(type: ts.Type, checker: ts.TypeChecker): boolean {
  return (
    typeMatchesOrigin(type, checker, HUB_STORE_ORIGINS) ||
    typeHasMemberFromFiles(type, checker, MUTATION_METHODS, HUB_STORE_ORIGIN_FILES)
  );
}

function isAllowedHubStateMutation(method: string, relPath: string, node: TSESTree.Node): boolean {
  if (relPath.endsWith(HUB_PROCESSOR_FILE) || relPath.endsWith(HUB_PROCESSOR_STATE_FILE)) {
    return true;
  }
  const callables = getEnclosingCallableNames(node);
  const nearest = callables[0];
  if (relPath.endsWith(HUB_STORE_FILE)) return nearest === method;
  if (relPath.endsWith(HUB_SERVICE_FILE)) {
    return nearest !== undefined && HUB_SERVICE_INIT_ALLOWLIST.get(nearest) === method;
  }
  if (relPath.endsWith(HUB_SIM_CRASH_STORE_FILE)) {
    return nearest === method && callables.includes("buildEventAndStateDelegates");
  }
  return false;
}

function checkKeyAgainstHubStore(
  env: StateCheckEnv,
  node: TSESTree.Node,
  keyRes: StaticStringResolution,
): void {
  if (keyRes.kind === "dynamic") {
    env.context.report({
      node,
      messageId: "dynamicHubStoreAccess",
      data: { target: "HubStoragePort" },
    });
    return;
  }
  for (const key of keyRes.values) {
    if (MUTATION_METHODS.has(key) && !isAllowedHubStateMutation(key, env.relPath, node)) {
      env.context.report({
        node,
        messageId: "unauthorizedHubStateMutation",
        data: { method: key },
      });
    }
  }
}

function checkReflectionOnStoreOrDb(env: StateCheckEnv, node: TSESTree.CallExpression): void {
  const match = matchReflectionAccessCall(node);
  if (match === null) return;
  const targetType = env.checker.getTypeAtLocation(
    env.services.esTreeNodeToTSNodeMap.get(unwrapExpression(match.targetArg)),
  );
  if (isDatabaseSyncType(targetType, env.checker)) {
    env.context.report({ node, messageId: "dynamicHubStoreAccess", data: { target: "DatabaseSync" } });
    return;
  }
  if (!isHubStoreType(targetType, env.checker)) return;
  if (match.kind === "enumerate" || match.keyArg === null) {
    env.context.report({ node, messageId: "dynamicHubStoreAccess", data: { target: "HubStoragePort" } });
    return;
  }
  checkKeyAgainstHubStore(env, node, resolveStaticStringValues(match.keyArg, env.services, env.checker));
}

function reportDatabaseSqlCall(env: StateCheckEnv, node: TSESTree.CallExpression): void {
  const callee = unwrapExpression(node.callee);
  if (callee.type !== AST_NODE_TYPES.MemberExpression) return;
  const member = getStaticMemberName(callee);
  if (member === null || !SQL_EXEC_METHODS.has(member)) return;
  const objType = env.checker.getTypeAtLocation(env.services.esTreeNodeToTSNodeMap.get(unwrapExpression(callee.object)));
  if (!isDatabaseSyncType(objType, env.checker)) return;
  const violation = inspectSqlArgument(env.relPath, node.arguments[0], env.services, env.checker);
  if (violation === "directHubStateSqlMutation" || violation === "dynamicHubStateSql") {
    env.context.report({ node: node.arguments[0] ?? node, messageId: violation });
  }
}

export const noDirectHubStateMutationRule = createOrcaRule<[], MessageId>({
  name: "no-direct-hub-state-mutation",
  meta: {
    type: "problem",
    defaultOptions: [],
    docs: {
      description:
        "禁止除中枢处理循环外直接修改工作组、小工单或对接状态（含方法绕过与直接 SQL 写入，见 ADR 0021）",
    },
    schema: [],
    messages: {
      unauthorizedHubStateMutation:
        "禁止在中枢处理循环之外直接调用工作组/小工单/对接状态写入方法「{{method}}」（ADR 0021）。请通过中枢事件入口（hubService.handleEvent / hubStore.appendEvent）写入事件，由处理循环在同步事务内按规则表推进状态。",
      dynamicHubStoreAccess:
        "禁止对受保护存储接口「{{target}}」使用动态计算属性名、Reflect 或批量枚举反射访问（ADR 0021）。请改用显式静态只读方法或向中枢写入事件。",
      directHubStateSqlMutation:
        "禁止绕过中枢处理循环直接通过 SQL 写入 hub_work_groups / hub_sub_tasks / hub_liaisons 状态表（ADR 0021）。请写入中枢事件，由处理循环在同步事务中统一推进状态。",
      dynamicHubStateSql:
        "禁止在非受控存储适配器中执行无法静态核验表名的动态 SQL 或别名提取 DatabaseSync.prepare / exec（ADR 0021）。请改用受控存储端口并在中枢处理循环内更新状态。",
    },
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context);
    const checker = services.program.getTypeChecker();
    const relPath = resolveRepoRelativePath(context.filename);
    const env: StateCheckEnv = { context, services, checker, relPath };

    return {
      MemberExpression(node) {
        const objType = checker.getTypeAtLocation(services.esTreeNodeToTSNodeMap.get(unwrapExpression(node.object)));
        if (isDatabaseSyncType(objType, checker)) {
          const violation = inspectDatabaseMemberAccess(relPath, node, services, checker);
          if (violation === "dynamicDatabaseAccess") {
            context.report({ node, messageId: "dynamicHubStoreAccess", data: { target: "DatabaseSync" } });
          } else if (violation === "dynamicHubStateSql") {
            context.report({ node, messageId: "dynamicHubStateSql" });
          }
          return;
        }
        if (isHubStoreType(objType, checker)) {
          checkKeyAgainstHubStore(env, node, getMemberKeyResolution(node, services, checker));
        }
      },
      ObjectPattern(node) {
        const patternType = resolveObjectPatternType(node, services, checker);
        if (patternType === null) return;
        if (isDatabaseSyncType(patternType, checker)) {
          for (const prop of node.properties) {
            if (prop.type !== AST_NODE_TYPES.Property) continue;
            const keyRes = getPatternPropertyKeyResolution(prop, services, checker);
            if (keyRes.kind === "dynamic" || keyRes.values.some((v) => SQL_EXEC_METHODS.has(v))) {
              context.report({ node: prop, messageId: "dynamicHubStateSql" });
            }
          }
          return;
        }
        if (!isHubStoreType(patternType, checker)) return;
        for (const prop of node.properties) {
          if (prop.type === AST_NODE_TYPES.Property) {
            checkKeyAgainstHubStore(env, prop, getPatternPropertyKeyResolution(prop, services, checker));
          }
        }
      },
      CallExpression(node) {
        checkReflectionOnStoreOrDb(env, node);
        reportDatabaseSqlCall(env, node);
      },
    };
  },
});
