import {
  AST_NODE_TYPES,
  type ParserServicesWithTypeInformation,
  type TSESTree,
} from "@typescript-eslint/utils";
import ts from "typescript";
import { resolveAliasedSymbol } from "./hub-boundary-helpers.ts";
import { getMemberKeyResolution, resolveStaticStringValues } from "./hub-boundary-static-eval.ts";

export const HUB_EVENTS_REPO_FILE = "apps/server/src/adapters/sqlite-hub-events-repo.ts";

export const SQL_EXEC_METHODS: ReadonlySet<string> = new Set(["prepare", "exec"]);

const HUB_STATE_SQL_WRITE_RE =
  /\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM|REPLACE\s+INTO)\s+["'`[]?(?:main\.)?(?:hub_work_groups|hub_sub_tasks|hub_liaisons)\b/iu;

const DYNAMIC_TABLE_SQL_WRITE_RE =
  /\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM|REPLACE\s+INTO)\s+["'`[]?(?:main\.)?__EXPR__/iu;

const SAFE_SQLITE_ADAPTER_SUFFIXES: readonly string[] = [
  "apps/server/src/adapters/sqlite-store.ts",
  "apps/server/src/adapters/sqlite-migrations.ts",
  "apps/server/src/adapters/sqlite-auth-events.ts",
  "apps/server/src/adapters/sqlite-conversation-sessions.ts",
  "apps/server/src/adapters/sqlite-hub-events-repo.ts",
  "apps/server/src/adapters/sqlite-hub-store.ts",
  "apps/server/src/adapters/sqlite-hub-tx.ts",
  "apps/server/src/service/hub/hub-sim-env.ts",
];

export type SqlCheckViolation =
  | "directHubStateSqlMutation"
  | "dynamicHubStateSql"
  | "dynamicDatabaseAccess"
  | null;

export function isDatabaseSyncType(
  type: ts.Type,
  checker: ts.TypeChecker,
  seen: Set<ts.Type> = new Set<ts.Type>(),
): boolean {
  if (seen.has(type)) return false;
  seen.add(type);
  const sym = resolveAliasedSymbol(type.getSymbol() ?? type.aliasSymbol, checker);
  if (sym !== undefined && sym.getName() === "DatabaseSync") {
    return true;
  }
  if (type.isUnionOrIntersection()) {
    return type.types.some((part) => isDatabaseSyncType(part, checker, seen));
  }
  if ((type.flags & ts.TypeFlags.TypeParameter) !== 0) {
    const constraint = checker.getBaseConstraintOfType(type);
    return constraint !== undefined && isDatabaseSyncType(constraint, checker, seen);
  }
  return false;
}

function isSafeSqliteAdapterFile(relPath: string): boolean {
  return SAFE_SQLITE_ADAPTER_SUFFIXES.some((suffix) => relPath.endsWith(suffix));
}

function buildTemplateSkeleton(node: TSESTree.TemplateLiteral): string {
  let text = node.quasis[0]?.value.cooked ?? "";
  for (let i = 0; i < node.expressions.length; i += 1) {
    text += "__EXPR__";
    text += node.quasis[i + 1]?.value.cooked ?? "";
  }
  return text;
}

export function inspectSqlArgument(
  relPath: string,
  sqlArg: TSESTree.CallExpressionArgument | undefined,
  services: ParserServicesWithTypeInformation,
  checker: ts.TypeChecker,
): SqlCheckViolation {
  if (relPath.endsWith(HUB_EVENTS_REPO_FILE)) return null;
  if (sqlArg === undefined || sqlArg.type === AST_NODE_TYPES.SpreadElement) {
    return "dynamicHubStateSql";
  }
  const resolved = resolveStaticStringValues(sqlArg, services, checker);
  if (resolved.kind === "known") {
    return resolved.values.some((sql) => HUB_STATE_SQL_WRITE_RE.test(sql))
      ? "directHubStateSqlMutation"
      : null;
  }
  if (sqlArg.type === AST_NODE_TYPES.TemplateLiteral) {
    const skeleton = buildTemplateSkeleton(sqlArg);
    if (HUB_STATE_SQL_WRITE_RE.test(skeleton)) return "directHubStateSqlMutation";
    if (DYNAMIC_TABLE_SQL_WRITE_RE.test(skeleton)) return "dynamicHubStateSql";
    if (isSafeSqliteAdapterFile(relPath)) return null;
  }
  return isSafeSqliteAdapterFile(relPath) ? null : "dynamicHubStateSql";
}

export function inspectDatabaseMemberAccess(
  relPath: string,
  node: TSESTree.MemberExpression,
  services: ParserServicesWithTypeInformation,
  checker: ts.TypeChecker,
): SqlCheckViolation {
  const keyRes = getMemberKeyResolution(node, services, checker);
  if (keyRes.kind === "dynamic") {
    return "dynamicDatabaseAccess";
  }
  const touchesSqlExec = keyRes.values.some((v) => SQL_EXEC_METHODS.has(v));
  if (!touchesSqlExec || isSafeSqliteAdapterFile(relPath)) return null;
  const isDirectCallCallee =
    node.parent.type === AST_NODE_TYPES.CallExpression && node.parent.callee === node;
  return isDirectCallCallee ? null : "dynamicHubStateSql";
}
