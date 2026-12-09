import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import { extractStaticString, getStaticMemberName } from "../core/ast-nodes.ts";
import { createOrcaRule } from "../core/rule-creator.ts";
import {
  HUB_STATE_TABLES,
  isAllowedHubStateMigrationSql,
} from "./hub-state-migration-sql.ts";

type MessageId =
  | "noStateTableName"
  | "dynamicSqlNotAllowed"
  | "disallowedStateMigrationSql";

const STATE_TABLE_RE = /\b(?:hub_work_groups|hub_sub_tasks|hub_liaisons)\b/iu;
const SQLITE_MODULE_RE = /^(?:node:)?sqlite$/u;
const SQLITE_FILE_RE =
  /(?:^|\/)apps\/server\/src\/adapters\/(?:(?:front-gate\/)?sqlite-[^/]+|sqlite\/[^/]+)\.ts$/u;
const ROOT_MIGRATIONS_FILE_RE =
  /(?:^|\/)apps\/server\/src\/adapters\/sqlite-migrations\.ts$/u;
const FOLDER_MIGRATIONS_FILE_RE =
  /(?:^|\/)apps\/server\/src\/adapters\/sqlite\/sqlite-migration-list\.ts$/u;
const HUB_STATE_MIGRATIONS_FILE_RE =
  /(?:^|\/)apps\/server\/src\/adapters\/sqlite\/sqlite-hub-state-migrations\.ts$/u;
const ROOT_MIGRATION_IMPORT_SOURCE_RE =
  /^\.\/(?:front-gate\/|sqlite\/)?sqlite-[^/]+\.ts$/u;
const FOLDER_MIGRATION_IMPORT_SOURCE_RE = /^\.\/sqlite-[^/]+\.ts$/u;
const MIGRATION_CONST_NAME_RE = /^MIGRATION_V\d+_[A-Z0-9_]+_SQL$/u;

function getMigrationImportSourcePattern(normalizedPath: string): RegExp | null {
  if (ROOT_MIGRATIONS_FILE_RE.test(normalizedPath)) return ROOT_MIGRATION_IMPORT_SOURCE_RE;
  if (FOLDER_MIGRATIONS_FILE_RE.test(normalizedPath)) return FOLDER_MIGRATION_IMPORT_SOURCE_RE;
  return null;
}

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
      return !HUB_STATE_TABLES.has(tableName);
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
  importSourcePattern: RegExp | null,
): ReadonlySet<string> {
  const names = new Set<string>();
  if (importSourcePattern === null) return names;
  for (const stmt of program.body) {
    if (
      stmt.type !== AST_NODE_TYPES.ImportDeclaration ||
      !importSourcePattern.test(stmt.source.value)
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

function recordMigrationNode(
  init: TSESTree.Expression,
  targetSet: Set<TSESTree.Node>,
): void {
  targetSet.add(init);
  if (init.type !== AST_NODE_TYPES.TemplateLiteral) return;
  const quasi = init.quasis[0];
  if (quasi !== undefined) targetSet.add(quasi);
}

function getExportedConstDeclarations(
  stmt: TSESTree.ProgramStatement,
): readonly TSESTree.VariableDeclarator[] {
  if (
    stmt.type !== AST_NODE_TYPES.ExportNamedDeclaration ||
    stmt.declaration?.type !== AST_NODE_TYPES.VariableDeclaration ||
    stmt.declaration.kind !== "const"
  ) {
    return [];
  }
  return stmt.declaration.declarations;
}

function collectHubStateMigrationNodes(program: TSESTree.Program): {
  readonly allowedNodes: ReadonlySet<TSESTree.Node>;
  readonly invalidLiteralNodes: ReadonlySet<TSESTree.Node>;
  readonly invalidHits: readonly TSESTree.Node[];
} {
  const allowedNodes = new Set<TSESTree.Node>();
  const invalidLiteralNodes = new Set<TSESTree.Node>();
  const invalidHits: TSESTree.Node[] = [];

  for (const stmt of program.body) {
    for (const item of getExportedConstDeclarations(stmt)) {
      if (item.id.type !== AST_NODE_TYPES.Identifier || item.init === null) continue;
      if (!MIGRATION_CONST_NAME_RE.test(item.id.name)) continue;
      const sql = extractStaticString(item.init);
      if (sql === null) continue;
      if (isAllowedHubStateMigrationSql(sql)) {
        recordMigrationNode(item.init, allowedNodes);
        continue;
      }
      recordMigrationNode(item.init, invalidLiteralNodes);
      invalidHits.push(item.init);
    }
  }

  return { allowedNodes, invalidLiteralNodes, invalidHits };
}

function isRegexExecReceiver(node: TSESTree.Expression): boolean {
  return node.type === AST_NODE_TYPES.Literal && "regex" in node;
}

function getForbiddenStateMigrationCallNode(
  node: TSESTree.CallExpression,
): TSESTree.Node | null {
  if (node.callee.type !== AST_NODE_TYPES.MemberExpression) return null;
  if (isRegexExecReceiver(node.callee.object)) return null;
  const method = getStaticMemberName(node.callee);
  if (method !== "prepare" && method !== "exec") return null;
  return node.arguments[0] ?? node;
}

function inspectSqlCall(
  node: TSESTree.CallExpression,
  localConstStrings: ReadonlySet<string>,
  migrationSqlLocalNames: ReadonlySet<string>,
): { readonly node: TSESTree.Node; readonly method: "prepare" | "exec" } | null {
  if (node.callee.type !== AST_NODE_TYPES.MemberExpression) return null;
  const method = getStaticMemberName(node.callee);
  if (method !== "prepare" && method !== "exec") return null;
  if (isRegexExecReceiver(node.callee.object)) return null;
  const arg = node.arguments[0];
  if (arg === undefined || extractStaticString(arg) !== null) return null;
  if (
    arg.type === AST_NODE_TYPES.Identifier &&
    (localConstStrings.has(arg.name) || migrationSqlLocalNames.has(arg.name))
  ) {
    return null;
  }
  if (arg.type === AST_NODE_TYPES.TemplateLiteral && isAllowedTemplateSql(arg, method)) {
    return null;
  }
  return { node: arg, method };
}

function reportBypassFindings(params: {
  readonly report: (descriptor: {
    readonly node: TSESTree.Node;
    readonly messageId: MessageId;
    readonly data?: Readonly<Record<string, string>>;
  }) => void;
  readonly isStorageFile: boolean;
  readonly disallowedMigrationNodes: readonly TSESTree.Node[];
  readonly tableHits: readonly { readonly node: TSESTree.Node; readonly table: string }[];
  readonly sqlHits: readonly { readonly node: TSESTree.Node; readonly method: "prepare" | "exec" }[];
}): void {
  for (const node of params.disallowedMigrationNodes) {
    params.report({ node, messageId: "disallowedStateMigrationSql" });
  }
  for (const hit of params.tableHits) {
    params.report({ node: hit.node, messageId: "noStateTableName", data: { table: hit.table } });
  }
  for (const hit of params.sqlHits) {
    if (hit.method === "prepare" || params.isStorageFile) {
      params.report({ node: hit.node, messageId: "dynamicSqlNotAllowed", data: { method: hit.method } });
    }
  }
}

export const noHubStateSqlBypassRule = createOrcaRule<[], MessageId>({
  name: "no-hub-state-sql-bypass",
  meta: {
    type: "problem",
    defaultOptions: [],
    docs: {
      description:
        "除状态写入口外，服务端其余文件禁止出现三张中枢状态表表名（sqlite-hub-schema.ts 建表及 sqlite-hub-state-migrations.ts 结构迁移常量除外），且 prepare（及存储文件 exec）只收静态常量或固定非状态目标模板（ADR 0022）",
    },
    schema: [],
    messages: {
      noStateTableName:
        '禁止在状态写入口（sqlite-hub-state-writer.ts）以外的服务端文件出现中枢状态表名 "{{table}}"（ADR 0022）。三张状态表的全部读写 SQL 必须收口在 apps/server/src/adapters/sqlite-hub-state-writer.ts；结构迁移常量仅允许写在 apps/server/src/adapters/sqlite/sqlite-hub-state-migrations.ts。',
      dynamicSqlNotAllowed:
        "禁止向 {{method}}() 传入动态 SQL 或外部变量（ADR 0022）。只允许传入本文件静态字符串常量（或 sqlite-migrations.ts / sqlite-migration-list.ts 中来自对应 sqlite-*.ts 的 MIGRATION_V*_SQL 常量），或静态前缀已写死非状态目标表/控制命令（SAVEPOINT、PRAGMA、VACUUM INTO）的模板字面量。",
      disallowedStateMigrationSql:
        "sqlite-hub-state-migrations.ts 只允许导出静态结构迁移常量 MIGRATION_V<n>_<名字>_SQL（CREATE TABLE、ALTER TABLE、CREATE INDEX、DROP INDEX、DROP TABLE 及重建表搬旧行的 INSERT INTO <非状态表> SELECT），禁止运行时读写状态表或直接执行 SQL（ADR 0022）。",
    },
  },
  create(context) {
    const normalizedPath = context.filename.replaceAll("\\", "/");
    let isStorageFile = SQLITE_FILE_RE.test(normalizedPath);
    const isHubStateMigrationsFile = HUB_STATE_MIGRATIONS_FILE_RE.test(normalizedPath);
    const migrationImportPattern = getMigrationImportSourcePattern(normalizedPath);
    let localConstStrings: ReadonlySet<string> = new Set();
    let migrationSqlLocalNames: ReadonlySet<string> = new Set();
    let skippedTableTextNodes: ReadonlySet<TSESTree.Node> = new Set();
    const disallowedMigrationNodes: TSESTree.Node[] = [];
    const tableHits: Array<{ readonly node: TSESTree.Node; readonly table: string }> = [];
    const sqlHits: Array<{ readonly node: TSESTree.Node; readonly method: "prepare" | "exec" }> = [];

    const checkTextForStateTable = (node: TSESTree.Node, text: string): void => {
      if (skippedTableTextNodes.has(node)) return;
      const match = STATE_TABLE_RE.exec(text);
      if (match !== null) tableHits.push({ node, table: match[0] });
    };

    return {
      Program(node) {
        localConstStrings = collectTopLevelStaticStrings(node);
        migrationSqlLocalNames = collectAllowedMigrationSqlLocalNames(node, migrationImportPattern);
        if (!isHubStateMigrationsFile) return;
        const collected = collectHubStateMigrationNodes(node);
        skippedTableTextNodes = new Set([...collected.allowedNodes, ...collected.invalidLiteralNodes]);
        disallowedMigrationNodes.push(...collected.invalidHits);
      },
      ImportDeclaration(node) {
        if (SQLITE_MODULE_RE.test(node.source.value)) isStorageFile = true;
      },
      Literal(node) {
        if (typeof node.value === "string") checkTextForStateTable(node, node.value);
      },
      TemplateElement(node) {
        checkTextForStateTable(node, node.value.cooked ?? node.value.raw);
      },
      CallExpression(node) {
        if (isHubStateMigrationsFile) {
          const forbiddenNode = getForbiddenStateMigrationCallNode(node);
          if (forbiddenNode !== null) {
            disallowedMigrationNodes.push(forbiddenNode);
            return;
          }
        }
        const hit = inspectSqlCall(node, localConstStrings, migrationSqlLocalNames);
        if (hit !== null) sqlHits.push(hit);
      },
      "Program:exit"() {
        reportBypassFindings({
          report: (descriptor) => { context.report(descriptor); },
          isStorageFile,
          disallowedMigrationNodes,
          tableHits,
          sqlHits,
        });
      },
    };
  },
});
