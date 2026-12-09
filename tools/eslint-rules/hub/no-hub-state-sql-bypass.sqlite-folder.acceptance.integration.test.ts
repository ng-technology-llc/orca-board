// #240 验收预写：B②。apps/server/src/adapters/sqlite/ 下的存储文件写碰三张中枢状态表
// （hub_work_groups、hub_sub_tasks、hub_liaisons）的 SQL，照旧被 orca/no-hub-state-sql-bypass 拦下。
// 「照旧」的标尺：同一段代码放在 adapters/ 根上的存储文件（adapters/sqlite-*.ts）里报几处，放进新文件夹也报几处，
// 放开文件夹不放松 SQL 规则。用仓库真实的 eslint.config.ts 跑（不只测规则本身，配置里给新文件夹开口子也算放松）。
import { describe, expect, it } from "vitest";
import {
  createSyntaxOnlyRepoEslint,
  lintRepoSnippetSyntaxOnly,
} from "../../testing/fixtures/eslint-runner.ts";

const RULE_ID = "orca/no-hub-state-sql-bypass";
const FIXTURE_FILE_NAME = "sqlite-acceptance-fixture.ts";
const SQLITE_FOLDER_PATH = `apps/server/src/adapters/sqlite/${FIXTURE_FILE_NAME}`;
const ADAPTERS_ROOT_PATH = `apps/server/src/adapters/${FIXTURE_FILE_NAME}`;

const STATE_TABLE_SQL_CASES: readonly { readonly label: string; readonly code: string }[] = [
  {
    label: "prepare 静态字符串里写 hub_work_groups",
    code: [
      'import type { DatabaseSync } from "node:sqlite";',
      "export function closeGroup(db: DatabaseSync, id: string): void {",
      "  db.prepare(\"UPDATE hub_work_groups SET state = 'closed' WHERE work_group_id = ?\").run(id);",
      "}",
      "",
    ].join("\n"),
  },
  {
    label: "exec 模板字面量里写 hub_sub_tasks",
    code: [
      'import type { DatabaseSync } from "node:sqlite";',
      "export function wipeSubTasks(db: DatabaseSync): void {",
      "  db.exec(`DELETE FROM hub_sub_tasks`);",
      "}",
      "",
    ].join("\n"),
  },
  {
    label: "迁移常量里写 hub_liaisons",
    code: 'export const MIGRATION_V9_ACCEPTANCE_SQL = "ALTER TABLE hub_liaisons ADD COLUMN note TEXT";\n',
  },
  {
    label: "prepare 拼接出状态表名（动态 SQL）",
    code: [
      'import type { DatabaseSync } from "node:sqlite";',
      'const STATE_TABLE = ["hub", "work", "groups"].join("_");',
      "export function readGroups(db: DatabaseSync): unknown[] {",
      '  return db.prepare("SELECT * FROM " + STATE_TABLE).all();',
      "}",
      "",
    ].join("\n"),
  },
  {
    label: "exec 拼出状态表名（动态 SQL，文件没直接引 node:sqlite）",
    code: [
      "interface ExecDb { exec(sql: string): void }",
      'const STATE_TABLE = ["hub", "liaisons"].join("_");',
      "export function resetLiaisons(db: ExecDb): void {",
      "  db.exec(`UPDATE ${STATE_TABLE} SET state = 'idle'`);",
      "}",
      "",
    ].join("\n"),
  },
];

const eslint = createSyntaxOnlyRepoEslint();

async function countRuleHits(code: string, relativePath: string): Promise<number> {
  const ruleIds = await lintRepoSnippetSyntaxOnly(eslint, code, relativePath);
  return ruleIds.filter((id) => id === RULE_ID).length;
}

describe("#240 B② adapters/sqlite/ 下碰三张中枢状态表的 SQL 照旧被拦", () => {
  it.each(STATE_TABLE_SQL_CASES)("#240 B②：$label，放进 adapters/sqlite/ 和放在 adapters/ 根上一样被拦", async ({ code }) => {
    const baselineHits = await countRuleHits(code, ADAPTERS_ROOT_PATH);
    const folderHits = await countRuleHits(code, SQLITE_FOLDER_PATH);
    expect(baselineHits, "标尺：adapters/ 根上的存储文件应被拦").toBeGreaterThan(0);
    expect(folderHits, "adapters/sqlite/ 下应和 adapters/ 根上拦下同样多处").toBe(baselineHits);
  });
});
