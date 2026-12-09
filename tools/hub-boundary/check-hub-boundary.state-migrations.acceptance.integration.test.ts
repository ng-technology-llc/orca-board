// #264 验收预写：B2①。sqlite-hub-state-migrations.ts 放一条给 hub_sub_tasks 加列的 ALTER TABLE 迁移常量，
// 由 sqlite-migration-list.ts 引用：依赖检查（check:deps 用的 .dependency-cruiser.mjs）零违规，
// ADR 0022 检查（check:hub-boundary）在仓库上全过。lint 那一份在
// tools/eslint-rules/hub/no-hub-state-sql-bypass.state-migrations.acceptance.integration.test.ts。
// 测试假定：新文件 apps/server/src/adapters/sqlite/sqlite-hub-state-migrations.ts，迁移清单文件照旧是
// apps/server/src/adapters/sqlite/sqlite-migration-list.ts。
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  REPO_ROOT,
  cruiseTempWorkspace,
  initBaseCruiseOptions,
} from "../testing/fixtures/check-deps-fixture.ts";
import { formatHubBoundaryViolations, runHubBoundaryCheck } from "./check-hub-boundary.ts";

const STATE_MIGRATIONS_PATH = "apps/server/src/adapters/sqlite/sqlite-hub-state-migrations.ts";
const MIGRATION_LIST_PATH = "apps/server/src/adapters/sqlite/sqlite-migration-list.ts";

const STATE_MIGRATIONS_SOURCE =
  'export const MIGRATION_V9_HUB_SUB_TASKS_ADD_DESIRED_ACTION_SQL = "ALTER TABLE hub_sub_tasks ADD COLUMN desired_action TEXT";\n';
const MIGRATION_LIST_SOURCE = [
  'import type { DatabaseSync } from "node:sqlite";',
  'import { MIGRATION_V9_HUB_SUB_TASKS_ADD_DESIRED_ACTION_SQL } from "./sqlite-hub-state-migrations.ts";',
  "",
  "export const SQLITE_FOLDER_MIGRATIONS = [",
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

beforeAll(async () => {
  await initBaseCruiseOptions();
});

describe("#264 B2① 新文件 + 迁移清单引用它，依赖检查和 ADR 0022 检查全过", () => {
  it("#264 b2①：依赖检查（check:deps）对 sqlite-hub-state-migrations.ts 和引用它的 sqlite-migration-list.ts 零违规", async () => {
    const outcome = await cruiseTempWorkspace({
      [STATE_MIGRATIONS_PATH]: STATE_MIGRATIONS_SOURCE,
      [MIGRATION_LIST_PATH]: MIGRATION_LIST_SOURCE,
    });
    expect(outcome.result.summary.violations.map((v) => `${v.rule.name}: ${v.from} → ${v.to}`)).toEqual([]);
    expect(outcome.exitCode).toBe(0);
  });

  it("#264 b2①：真实仓库里新文件存在，依赖检查对仓库真实的迁移清单与新文件零违规", async () => {
    const stateMigrations = await readFile(resolve(REPO_ROOT, STATE_MIGRATIONS_PATH), "utf8");
    const migrationList = await readFile(resolve(REPO_ROOT, MIGRATION_LIST_PATH), "utf8");
    const outcome = await cruiseTempWorkspace({
      [STATE_MIGRATIONS_PATH]: stateMigrations,
      [MIGRATION_LIST_PATH]: migrationList,
    });
    expect(outcome.result.summary.violations.map((v) => `${v.rule.name}: ${v.from} → ${v.to}`)).toEqual([]);
    expect(outcome.exitCode).toBe(0);
  });

  it("#264 b2①：ADR 0022 检查（check:hub-boundary）在放开新文件后的仓库上全过", async () => {
    const result = await runHubBoundaryCheck(REPO_ROOT);
    expect(formatHubBoundaryViolations(result.violations)).toBe("");
    expect(result.ok).toBe(true);
  });
});
