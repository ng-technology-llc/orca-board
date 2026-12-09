import { noHubStateSqlBypassRule } from "./no-hub-state-sql-bypass.ts";
import { createRuleTester } from "../../testing/fixtures/rule-tester.ts";

const ruleTester = createRuleTester();

ruleTester.run("no-hub-state-sql-bypass", noHubStateSqlBypassRule, {
  valid: [
    {
      filename: "apps/server/src/adapters/sqlite-hub-store.ts",
      code: 'const Q = "SELECT * FROM hub_roles WHERE role_slot_key = ?"; db.prepare(Q); db.prepare("SELECT * FROM hub_alerts");',
    },
    {
      filename: "apps/server/src/adapters/sqlite-hub-events-repo.ts",
      code: 'const ph = "?, ?"; db.prepare(`DELETE FROM hub_terminal_watermarks WHERE agent_id IN (${ph})`);',
    },
    {
      filename: "apps/server/src/adapters/sqlite-hub-store.ts",
      code: 'const where = "WHERE resolved_at IS NULL"; db.prepare(`SELECT payload_json FROM hub_alerts ${where}`);',
    },
    {
      filename: "apps/server/src/adapters/sqlite-hub-tx.ts",
      code: 'const sp = "sp_1"; db.exec(`SAVEPOINT ${sp}`); db.exec(`RELEASE SAVEPOINT ${sp}`); db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);',
    },
    {
      filename: "apps/server/src/adapters/sqlite-migrations.ts",
      code: 'import { MIGRATION_V4_HUB_SQL } from "./sqlite-hub-schema.ts"; import { MIGRATION_V5_FRONT_GATE_SQL } from "./front-gate/sqlite-front-gate-store.ts"; import { MIGRATION_V9_FAST_LANE_SQL } from "./sqlite/sqlite-fast-lane.ts"; db.exec(MIGRATION_V4_HUB_SQL); db.exec(MIGRATION_V5_FRONT_GATE_SQL); db.exec(MIGRATION_V9_FAST_LANE_SQL); db.exec(`PRAGMA user_version = ${v}`); db.exec(`VACUUM INTO \'${p}\'`);',
    },
    {
      filename: "apps/server/src/adapters/sqlite/sqlite-migration-list.ts",
      code: 'import { MIGRATION_V9_FAST_LANE_SQL } from "./sqlite-fast-lane.ts"; db.exec(MIGRATION_V9_FAST_LANE_SQL);',
    },
    {
      filename: "apps/server/src/adapters/agy-full-output.ts",
      code: 'const m = /abc/.exec(raw); const m2 = RE.exec(raw); export const x = [m, m2];',
    },
  ],
  invalid: [
    {
      filename: "apps/server/src/adapters/sqlite-hub-store.ts",
      code: 'db.prepare("UPDATE hub_work_groups SET state = ? WHERE work_group_id = ?");',
      errors: [{ messageId: "noStateTableName" }],
    },
    {
      filename: "apps/server/src/adapters/front-gate/sqlite-front-gate-store.ts",
      code: 'db.prepare("SELECT * FROM hub_work_groups");',
      errors: [{ messageId: "noStateTableName" }],
    },
    {
      filename: "apps/server/src/adapters/hub-query-helper.ts",
      code: 'export function leak(db: { prepare: (s: string) => void }, tbl: string): void { db.prepare("UPDATE hub_work_groups SET state = ?"); db.prepare("UPDATE " + tbl + " SET state = ?"); }',
      errors: [
        { messageId: "noStateTableName" },
        { messageId: "dynamicSqlNotAllowed" },
      ],
    },
    {
      filename: "apps/server/src/adapters/front-gate/helper.ts",
      code: "export function leak(db: { prepare: (s: string) => void }, sql: string): void { db.prepare(sql); }",
      errors: [{ messageId: "dynamicSqlNotAllowed" }],
    },
    {
      filename: "apps/server/src/adapters/sqlite-hub-events-repo.ts",
      code: 'db.prepare("SELECT * FROM hub_sub_tasks");',
      errors: [{ messageId: "noStateTableName" }],
    },
    {
      filename: "apps/server/src/service/hub/hub-sim-env.ts",
      code: 'import { DatabaseSync } from "node:sqlite"; const db = new DatabaseSync(":memory:"); db.prepare(`SELECT * FROM hub_liaisons`);',
      errors: [{ messageId: "noStateTableName" }],
    },
    {
      filename: "apps/server/src/adapters/sqlite-hub-store.ts",
      code: "function run(sql: string) { db.prepare(sql); }",
      errors: [{ messageId: "dynamicSqlNotAllowed" }],
    },
    {
      filename: "apps/server/src/adapters/sqlite-hub-store.ts",
      code: 'let q = "SELECT 1"; db.prepare(q);',
      errors: [{ messageId: "dynamicSqlNotAllowed" }],
    },
    {
      filename: "apps/server/src/adapters/sqlite-hub-store.ts",
      code: "db.prepare(`UPDATE ${tbl} SET state = ?`);",
      errors: [{ messageId: "dynamicSqlNotAllowed" }],
    },
    {
      filename: "apps/server/src/adapters/sqlite-hub-store.ts",
      code: "db.prepare(`SELECT * FROM ${tbl} WHERE id = ?`);",
      errors: [{ messageId: "dynamicSqlNotAllowed" }],
    },
    {
      filename: "apps/server/src/adapters/sqlite-hub-tx.ts",
      code: "db.exec(`UPDATE hub_roles SET wake_count = 0; ${extra}`);",
      errors: [{ messageId: "dynamicSqlNotAllowed" }],
    },
    {
      filename: "apps/server/src/adapters/sqlite-hub-store.ts",
      code: 'import { MIGRATION_V4_HUB_SQL } from "./sqlite-hub-schema.ts"; db.exec(MIGRATION_V4_HUB_SQL);',
      errors: [{ messageId: "dynamicSqlNotAllowed" }],
    },
    {
      filename: "apps/server/src/adapters/sqlite/sqlite-fast-lane.ts",
      code: 'db.prepare("SELECT * FROM hub_work_groups");',
      errors: [{ messageId: "noStateTableName" }],
    },
    {
      filename: "apps/server/src/adapters/sqlite/sqlite-fast-lane.ts",
      code: "export function leak(db: { exec: (s: string) => void }, tbl: string): void { db.exec(`UPDATE ${tbl} SET state = 'idle'`); }",
      errors: [{ messageId: "dynamicSqlNotAllowed" }],
    },
    {
      filename: "apps/server/src/adapters/sqlite/sqlite-other.ts",
      code: 'import { MIGRATION_V9_FAST_LANE_SQL } from "./sqlite-fast-lane.ts"; db.exec(MIGRATION_V9_FAST_LANE_SQL);',
      errors: [{ messageId: "dynamicSqlNotAllowed" }],
    },
    {
      filename: "apps/server/src/adapters/sqlite/sqlite-migration-list.ts",
      code: 'import { MIGRATION_V4_HUB_SQL } from "../sqlite-hub-schema.ts"; import { MIGRATION_V9_FAST_LANE_SQL } from "./nested/sqlite-fast-lane.ts"; db.exec(MIGRATION_V4_HUB_SQL); db.exec(MIGRATION_V9_FAST_LANE_SQL);',
      errors: [
        { messageId: "dynamicSqlNotAllowed" },
        { messageId: "dynamicSqlNotAllowed" },
      ],
    },
  ],
});
