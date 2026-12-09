import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import { extractStaticString, getStaticMemberName } from "../core/ast-nodes.ts";
import { createOrcaRule } from "../core/rule-creator.ts";

type MessageId = "noStateTableName" | "dynamicSqlNotAllowed";

const STATE_TABLES: ReadonlySet<string> = new Set([
  "hub_work_groups",
  "hub_sub_tasks",
  "hub_liaisons",
]);
const STATE_TABLE_RE = /\b(?:hub_work_groups|hub_sub_tasks|hub_liaisons)\b/iu;
const SQLITE_MODULE_RE = /^(?:node:)?sqlite$/u;
const SQLITE_FILE_RE =
  /(?:^|\/)apps\/server\/src\/adapters\/(?:front-gate\/)?sqlite-[^/]+\.ts$/u;
const MIGRATIONS_FILE_RE = /(?:^|\/)apps\/server\/src\/adapters\/sqlite-migrations\.ts$/u;
const MIGRATION_IMPORT_SOURCE_RE = /^\.\/(?:front-gate\/)?sqlite-[^/]+\.ts$/u;
const MIGRATION_CONST_NAME_RE = /^MIGRATION_V\d+_[A-Z0-9_]+_SQL$/u;

const ALLOWED_CONTROL_PREFIXES: readonly RegExp[] = [
  /^(?:SAVEPOINT|RELEASE\s+SAVEPOINT|ROLLBACK\s+TO\s+SAVEPOINT)\s+$/iu,
  /^PRAGMA\s+[a-z_][a-z0-9_]*\s*=\s*$/iu,
  /^VACUUM\s+INTO\s+'$/iu,
];

const ALLOWED_DML_PREFIXES: readonly RegExp[] = [
  /^SELECT\s+[\s\S]+?\s+FROM\s+([a-z_][a-z0-9_]*)(?:\s|$)/iu,
  /^INSERT(?:\s+OR\s+(?:IGNORE|REPLACE|ABORT|FAIL|ROLLBACK))?\s+INTO\s+([a-z_][a-z0-9_]*)(?:\s|\()/iu,
  /^UPDATE\s+([a-z_][a-z0-9_]*)\s+SET\s+/iu,
  /^DELETE\s+FROM\s+([a-z_][a-z0-9_]*)(?:\s|$)/iu,
];

function isAllowedTemplateSql(
  node: TSESTree.TemplateLiteral,
  method: "prepare" | "exec",
): boolean {
  const prefix = (node.quasis[0]?.value.cooked ?? "").trimStart();
  if (prefix.includes(";")) return false;
  if (ALLOWED_CONTROL_PREFIXES.some((re) => re.test(prefix))) return true;
  if (method !== "prepare") return false;
  for (const re of ALLOWED_DML_PREFIXES) {
    const match = re.exec(prefix);
    const tableName = match?.[1]?.toLowerCase();
    if (tableName !== undefined) {
      return !STATE_TABLES.has(tableName);
    }
  }
  return false;
}

function collectTopLevelStaticStrings(program: TSESTree.Program): ReadonlySet<string> {
  const names = new Set<string>();
  for (const stmt of program.body) {
    const decl =
      stmt.type === AST_NODE_TYPES.ExportNamedDeclaration ? stmt.declaration : stmt;
    if (decl?.type !== AST_NODE_TYPES.VariableDeclaration || decl.kind !== "const") {
      continue;
    }
    for (const item of decl.declarations) {
      if (
        item.id.type === AST_NODE_TYPES.Identifier &&
        item.init !== null &&
        extractStaticString(item.init) !== null
      ) {
        names.add(item.id.name);
      }
    }
  }
  return names;
}

function collectAllowedMigrationSqlLocalNames(
  program: TSESTree.Program,
  isMigrationsFile: boolean,
): ReadonlySet<string> {
  const names = new Set<string>();
  if (!isMigrationsFile) return names;
  for (const stmt of program.body) {
    if (
      stmt.type !== AST_NODE_TYPES.ImportDeclaration ||
      !MIGRATION_IMPORT_SOURCE_RE.test(stmt.source.value)
    ) {
      continue;
    }
    for (const spec of stmt.specifiers) {
      if (
        spec.type === AST_NODE_TYPES.ImportSpecifier &&
        spec.imported.type === AST_NODE_TYPES.Identifier &&
        MIGRATION_CONST_NAME_RE.test(spec.imported.name)
      ) {
        names.add(spec.local.name);
      }
    }
  }
  return names;
}

function isRegexExecReceiver(node: TSESTree.Expression): boolean {
  return node.type === AST_NODE_TYPES.Literal && "regex" in node;
}

export const noHubStateSqlBypassRule = createOrcaRule<[], MessageId>({
  name: "no-hub-state-sql-bypass",
  meta: {
    type: "problem",
    defaultOptions: [],
    docs: {
      description:
        "除状态写入口外，服务端其余文件禁止出现三张中枢状态表表名，且 prepare（及存储文件 exec）只收静态常量或固定非状态目标模板（ADR 0022）",
    },
    schema: [],
    messages: {
      noStateTableName:
        '禁止在状态写入口（sqlite-hub-state-writer.ts）以外的服务端文件出现中枢状态表名 "{{table}}"（ADR 0022）。三张状态表的全部读写 SQL 必须收口在 apps/server/src/adapters/sqlite-hub-state-writer.ts。',
      dynamicSqlNotAllowed:
        "禁止向 {{method}}() 传入动态 SQL 或外部变量（ADR 0022）。只允许传入本文件静态字符串常量（或 sqlite-migrations.ts 中来自 sqlite-*.ts 的 MIGRATION_V*_SQL 常量），或静态前缀已写死非状态目标表/控制命令（SAVEPOINT、PRAGMA、VACUUM INTO）的模板字面量。",
    },
  },
  create(context) {
    const normalizedPath = context.filename.replaceAll("\\", "/");
    let isStorageFile = SQLITE_FILE_RE.test(normalizedPath);
    const isMigrationsFile = MIGRATIONS_FILE_RE.test(normalizedPath);
    let localConstStrings: ReadonlySet<string> = new Set();
    let migrationSqlLocalNames: ReadonlySet<string> = new Set();
    const tableHits: Array<{ readonly node: TSESTree.Node; readonly table: string }> = [];
    const sqlHits: Array<{ readonly node: TSESTree.Node; readonly method: "prepare" | "exec" }> = [];

    return {
      Program(node) {
        localConstStrings = collectTopLevelStaticStrings(node);
        migrationSqlLocalNames = collectAllowedMigrationSqlLocalNames(node, isMigrationsFile);
      },
      ImportDeclaration(node) {
        if (SQLITE_MODULE_RE.test(node.source.value)) isStorageFile = true;
      },
      Literal(node) {
        if (typeof node.value !== "string") return;
        const match = STATE_TABLE_RE.exec(node.value);
        if (match !== null) tableHits.push({ node, table: match[0] });
      },
      TemplateElement(node) {
        const text = node.value.cooked ?? node.value.raw;
        const match = STATE_TABLE_RE.exec(text);
        if (match !== null) tableHits.push({ node, table: match[0] });
      },
      CallExpression(node) {
        if (node.callee.type !== AST_NODE_TYPES.MemberExpression) return;
        const method = getStaticMemberName(node.callee);
        if (method !== "prepare" && method !== "exec") return;
        if (isRegexExecReceiver(node.callee.object)) return;
        const arg = node.arguments[0];
        if (arg === undefined) return;
        if (extractStaticString(arg) !== null) return;
        if (
          arg.type === AST_NODE_TYPES.Identifier &&
          (localConstStrings.has(arg.name) || migrationSqlLocalNames.has(arg.name))
        ) {
          return;
        }
        if (
          arg.type === AST_NODE_TYPES.TemplateLiteral &&
          isAllowedTemplateSql(arg, method)
        ) {
          return;
        }
        sqlHits.push({ node: arg, method });
      },
      "Program:exit"() {
        for (const hit of tableHits) {
          context.report({ node: hit.node, messageId: "noStateTableName", data: { table: hit.table } });
        }
        for (const hit of sqlHits) {
          if (hit.method === "prepare" || isStorageFile) {
            context.report({ node: hit.node, messageId: "dynamicSqlNotAllowed", data: { method: hit.method } });
          }
        }
      },
    };
  },
});
