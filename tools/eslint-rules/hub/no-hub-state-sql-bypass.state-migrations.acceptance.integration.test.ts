// #264 验收预写：B2①②③。apps/server/src/adapters/sqlite/sqlite-hub-state-migrations.ts 这一个文件
// 允许出现三张中枢状态表（hub_work_groups、hub_sub_tasks、hub_liaisons）的表名，但只许结构语句。
// 用仓库真实的 eslint.config.ts 对夹具跑，断言 orca/no-hub-state-sql-bypass 放行或报错：
//   - 结构语句放在这个文件里放行，放在别处（adapters/sqlite/ 下别的文件、同名但在别的文件夹）照旧被拦；
//   - 运行时读写（UPDATE、DELETE、SELECT 查询、普通 INSERT ... VALUES）放在这个文件里照旧被拦；
//   - 重建表搬旧行的 INSERT INTO <新表> SELECT ... FROM <状态表> 在这个文件里放行，放在别处照旧被拦。
// 测试假定：文件路径 apps/server/src/adapters/sqlite/sqlite-hub-state-migrations.ts，常量名 MIGRATION_V<n>_<名字>_SQL。
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  REPO_ROOT,
  createSyntaxOnlyRepoEslint,
  lintRepoSnippetSyntaxOnly,
} from "../../testing/fixtures/eslint-runner.ts";

const RULE_ID = "orca/no-hub-state-sql-bypass";
const TARGET_PATH = "apps/server/src/adapters/sqlite/sqlite-hub-state-migrations.ts";
const MIGRATION_LIST_PATH = "apps/server/src/adapters/sqlite/sqlite-migration-list.ts";
const OTHER_SQLITE_FILE_PATH = "apps/server/src/adapters/sqlite/sqlite-acceptance-fixture.ts";
const NESTED_SAME_NAME_PATH = "apps/server/src/adapters/sqlite/nested/sqlite-hub-state-migrations.ts";
const ADAPTERS_ROOT_SAME_NAME_PATH = "apps/server/src/adapters/sqlite-hub-state-migrations.ts";

interface SqlCase {
  readonly label: string;
  readonly code: string;
}

// 结构语句：加列、建表、建索引、删索引。
const STRUCTURE_CASES: readonly SqlCase[] = [
  {
    label: "给 hub_sub_tasks 加列的 ALTER TABLE 常量",
    code: 'export const MIGRATION_V9_HUB_SUB_TASKS_ADD_DESIRED_ACTION_SQL = "ALTER TABLE hub_sub_tasks ADD COLUMN desired_action TEXT";\n',
  },
  {
    label: "CREATE TABLE / CREATE INDEX / DROP INDEX（多行模板字面量，无插值）",
    code: [
      "export const MIGRATION_V9_HUB_LIAISON_NOTES_SQL = `",
      "  CREATE TABLE hub_liaison_notes (",
      "    liaison_id TEXT NOT NULL REFERENCES hub_liaisons(liaison_id),",
      "    note TEXT NOT NULL",
      "  ) STRICT;",
      "  CREATE INDEX idx_hub_sub_tasks_state ON hub_sub_tasks(state);",
      "  DROP INDEX IF EXISTS idx_hub_work_groups_old;",
      "`;",
      "",
    ].join("\n"),
  },
  {
    label: "多条常量并存（加列 + 建索引）",
    code: [
      'export const MIGRATION_V9_HUB_SUB_TASKS_ADD_COL_SQL = "ALTER TABLE hub_sub_tasks ADD COLUMN extra TEXT";',
      'export const MIGRATION_V10_HUB_SUB_TASKS_INDEX_SQL = "CREATE INDEX idx_hub_sub_tasks_extra ON hub_sub_tasks(extra)";',
      "",
    ].join("\n"),
  },
];

// 重建表搬旧行（B2③）：CREATE 新表 → INSERT INTO 新表 SELECT 旧表 → DROP 旧表 → RENAME。
const REBUILD_CASE: SqlCase = {
  label: "重建表：CREATE 新表 + INSERT INTO hub_sub_tasks_new SELECT ... FROM hub_sub_tasks + DROP TABLE + RENAME",
  code: [
    "export const MIGRATION_V9_HUB_SUB_TASKS_REBUILD_SQL = `",
    "  CREATE TABLE hub_sub_tasks_new (sub_task_id TEXT PRIMARY KEY, state TEXT NOT NULL, desired_action TEXT) STRICT;",
    "  INSERT INTO hub_sub_tasks_new (sub_task_id, state) SELECT sub_task_id, state FROM hub_sub_tasks;",
    "  DROP TABLE hub_sub_tasks;",
    "  ALTER TABLE hub_sub_tasks_new RENAME TO hub_sub_tasks;",
    "`;",
    "",
  ].join("\n"),
};

// 运行时读写（B2②）：这个文件里照旧被拦。
const RUNTIME_CASES: readonly SqlCase[] = [
  {
    label: "UPDATE hub_sub_tasks 常量",
    code: "export const MIGRATION_V9_BAD_UPDATE_SQL = \"UPDATE hub_sub_tasks SET state = 'closed' WHERE sub_task_id = 'x'\";\n",
  },
  {
    label: "DELETE FROM hub_work_groups 常量",
    code: 'export const MIGRATION_V9_BAD_DELETE_SQL = "DELETE FROM hub_work_groups WHERE work_group_id = \'x\'";\n',
  },
  {
    label: "SELECT ... FROM hub_liaisons 常量",
    code: 'export const MIGRATION_V9_BAD_SELECT_SQL = "SELECT liaison_id FROM hub_liaisons";\n',
  },
  {
    label: "普通 INSERT ... VALUES 常量",
    code: "export const MIGRATION_V9_BAD_INSERT_SQL = \"INSERT INTO hub_sub_tasks (sub_task_id, state) VALUES ('x', 'open')\";\n",
  },
  {
    label: "结构语句后面夹带 UPDATE（同一条常量里多语句）",
    code: [
      "export const MIGRATION_V9_BAD_MIXED_SQL = `",
      "  ALTER TABLE hub_sub_tasks ADD COLUMN desired_action TEXT;",
      "  UPDATE hub_sub_tasks SET desired_action = 'none';",
      "`;",
      "",
    ].join("\n"),
  },
  {
    label: "重建表后夹带 DELETE（同一条常量里多语句）",
    code: [
      "export const MIGRATION_V9_BAD_REBUILD_DELETE_SQL = `",
      "  INSERT INTO hub_sub_tasks_new SELECT * FROM hub_sub_tasks;",
      "  DELETE FROM hub_sub_tasks;",
      "`;",
      "",
    ].join("\n"),
  },
  {
    label: "db.prepare 里直接写 SELECT 查询",
    code: [
      'import type { DatabaseSync } from "node:sqlite";',
      "export function readSubTasks(db: DatabaseSync): unknown[] {",
      '  return db.prepare("SELECT * FROM hub_sub_tasks").all();',
      "}",
      "",
    ].join("\n"),
  },
  {
    label: "db.exec 里直接写 UPDATE",
    code: [
      'import type { DatabaseSync } from "node:sqlite";',
      "export function closeAll(db: DatabaseSync): void {",
      "  db.exec(`UPDATE hub_work_groups SET state = 'closed'`);",
      "}",
      "",
    ].join("\n"),
  },
];

// B2①：sqlite-migration-list.ts 引这个文件的迁移常量并交给 db.exec。
const MIGRATION_LIST_CODE = [
  'import type { DatabaseSync } from "node:sqlite";',
  'import { MIGRATION_V9_HUB_SUB_TASKS_ADD_DESIRED_ACTION_SQL } from "./sqlite-hub-state-migrations.ts";',
  "",
  "export interface SqliteMigration {",
  "  readonly version: number;",
  "  readonly name: string;",
  "  readonly up: (db: DatabaseSync) => void;",
  "}",
  "",
  "export const SQLITE_FOLDER_MIGRATIONS: SqliteMigration[] = [",
  "  {",
  "    version: 9,",
  '    name: "hub_sub_tasks_add_desired_action",',
  "    up(db: DatabaseSync): void {",
  "      db.exec(MIGRATION_V9_HUB_SUB_TASKS_ADD_DESIRED_ACTION_SQL);",
  "    },",
  "  },",
  "];",
  "",
].join("\n");

const eslint = createSyntaxOnlyRepoEslint();

async function lintIds(code: string, relativePath: string): Promise<readonly string[]> {
  return lintRepoSnippetSyntaxOnly(eslint, code, relativePath);
}

async function countRuleHits(code: string, relativePath: string): Promise<number> {
  return (await lintIds(code, relativePath)).filter((id) => id === RULE_ID).length;
}

describe("#264 B2① 结构语句在 sqlite-hub-state-migrations.ts 里放行、放在别处照旧被拦", () => {
  it.each(STRUCTURE_CASES)("#264 b2①：$label，放进 sqlite-hub-state-migrations.ts 全过 lint", async ({ code }) => {
    expect(await lintIds(code, TARGET_PATH)).toEqual([]);
  });

  it.each(STRUCTURE_CASES)("#264 b2①：$label，放到 adapters/sqlite/ 下别的文件照旧被拦", async ({ code }) => {
    expect(await countRuleHits(code, OTHER_SQLITE_FILE_PATH)).toBeGreaterThan(0);
  });

  it.each(STRUCTURE_CASES)(
    "#264 b2①：$label，同名文件放在 sqlite/ 里再套一层或 adapters/ 根上照旧被拦（只放行这一个路径）",
    async ({ code }) => {
      expect(await countRuleHits(code, NESTED_SAME_NAME_PATH)).toBeGreaterThan(0);
      expect(await countRuleHits(code, ADAPTERS_ROOT_SAME_NAME_PATH)).toBeGreaterThan(0);
    },
  );

  it("#264 b2①：sqlite-migration-list.ts 引新文件的迁移常量并 db.exec 它，全过 lint", async () => {
    expect(await lintIds(MIGRATION_LIST_CODE, MIGRATION_LIST_PATH)).toEqual([]);
  });

  it("#264 b2①：真实的 sqlite-hub-state-migrations.ts 存在，lint 对它零报错、导出名都是 MIGRATION_V<n>_<名字>_SQL", async () => {
    const source = await readFile(resolve(REPO_ROOT, TARGET_PATH), "utf8");
    expect(await lintIds(source, TARGET_PATH)).toEqual([]);
    const exportedNames = [...source.matchAll(/^export\s+(?:const|function|let|var|class|enum)\s+([A-Za-z0-9_$]+)/gmu)].map(
      (m) => m[1],
    );
    for (const name of exportedNames) {
      expect(name).toMatch(/^MIGRATION_V\d+_[A-Z0-9_]+_SQL$/u);
    }
  });
});

describe("#264 B2② 运行时读写在 sqlite-hub-state-migrations.ts 里照旧被拦", () => {
  it.each(RUNTIME_CASES)("#264 b2②：$label，放进 sqlite-hub-state-migrations.ts 照旧被拦", async ({ code }) => {
    expect(await countRuleHits(code, TARGET_PATH)).toBeGreaterThan(0);
  });
});

describe("#264 B2③ 重建表搬旧行的 INSERT INTO ... SELECT 在 sqlite-hub-state-migrations.ts 里放行", () => {
  it(`#264 b2③：${REBUILD_CASE.label}，放进 sqlite-hub-state-migrations.ts 全过 lint`, async () => {
    expect(await lintIds(REBUILD_CASE.code, TARGET_PATH)).toEqual([]);
  });

  it("#264 b2③：同样的重建表内容放到 adapters/sqlite/ 下别的文件照旧被拦", async () => {
    expect(await countRuleHits(REBUILD_CASE.code, OTHER_SQLITE_FILE_PATH)).toBeGreaterThan(0);
  });

  it("#264 b2③：同样的重建表内容放到同名但在别的文件夹的文件里照旧被拦", async () => {
    expect(await countRuleHits(REBUILD_CASE.code, NESTED_SAME_NAME_PATH)).toBeGreaterThan(0);
    expect(await countRuleHits(REBUILD_CASE.code, ADAPTERS_ROOT_SAME_NAME_PATH)).toBeGreaterThan(0);
  });

  it("#264 b2③：单独一句 SELECT ... FROM hub_sub_tasks（不是 INSERT INTO ... SELECT）在这个文件里仍被拦", async () => {
    const code = 'export const MIGRATION_V9_BAD_PLAIN_SELECT_SQL = "SELECT sub_task_id, state FROM hub_sub_tasks";\n';
    expect(await countRuleHits(code, TARGET_PATH)).toBeGreaterThan(0);
  });
});
