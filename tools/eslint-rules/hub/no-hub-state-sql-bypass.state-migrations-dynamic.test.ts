import { noHubStateSqlBypassRule } from "./no-hub-state-sql-bypass.ts";
import { createRuleTester } from "../../testing/fixtures/rule-tester.ts";

const ruleTester = createRuleTester();
const MIGRATIONS_FILE = "apps/server/src/adapters/sqlite/sqlite-hub-state-migrations.ts";

// 验收 #264 B2②：sqlite-hub-state-migrations.ts 里的迁移常量必须是静态字符串，
// 才能逐条校验「只有结构语句」。把表名拆开拼接（连接、join、模板插值）能绕过表名检查，
// 让 UPDATE/DELETE 经 sqlite-migration-list.ts 的 db.exec 在运行时执行。
ruleTester.run("no-hub-state-sql-bypass (state migrations: dynamic SQL)", noHubStateSqlBypassRule, {
  valid: [],
  invalid: [
    {
      name: "字符串连接拆开表名 UPDATE hub_ + sub_tasks",
      filename: MIGRATIONS_FILE,
      code: 'export const MIGRATION_V9_SPLIT_CONCAT_SQL = "UPDATE hub_" + "sub_tasks SET state = \'closed\'";',
      errors: [{ messageId: "disallowedStateMigrationSql" }],
    },
    {
      name: "数组 join 拆开表名 DELETE FROM hub_ + liaisons",
      filename: MIGRATIONS_FILE,
      code: 'export const MIGRATION_V9_SPLIT_JOIN_SQL = ["DELETE FROM hub_", "liaisons"].join("");',
      errors: [{ messageId: "disallowedStateMigrationSql" }],
    },
    {
      name: "模板插值带入拼出来的表名",
      filename: MIGRATIONS_FILE,
      code: 'const T = "hub_" + "sub_tasks"; export const MIGRATION_V9_SPLIT_TPL_SQL = `UPDATE ${T} SET state = \'closed\'`;',
      errors: [{ messageId: "disallowedStateMigrationSql" }],
    },
  ],
});
