// #254（237-4c）通用②：用主干现有迁移造旧库、放样例行，升级后已有行数和关键字段不变，新表在。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { z } from "zod";
import { SQLITE_MIGRATIONS, runSqliteMigrations } from "../sqlite-migrations.ts";
import { createSqliteTaskAccounting } from "./sqlite-task-accounting.ts";

const MAIN_LAST_VERSION = 8;

const NameRow = z.object({ name: z.string() });
const CountRow = z.object({ n: z.number().int() });

function tables(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => NameRow.parse(r).name);
}

function counts(db: DatabaseSync): Record<string, number> {
  return Object.fromEntries(
    tables(db).map((t) => [t, CountRow.parse(db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get()).n]),
  );
}

function columns(db: DatabaseSync, table: string): string[] {
  return db
    .prepare(`PRAGMA table_info("${table}")`)
    .all()
    .map((r) => NameRow.parse(r).name);
}

let workDir = "";
beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), "orca-254-up-"));
});
afterAll(() => {
  if (workDir !== "") rmSync(workDir, { recursive: true, force: true });
});

it("#254 通用② 旧库（主干迁移到 v8）升级：已有表行数与关键字段不变，新增游标表与记账表，再启动不重跑", () => {
  const dbFile = join(workDir, "old.sqlite");
  const backupsDir = join(workDir, "backups");
  const oldDb = new DatabaseSync(dbFile);
  runSqliteMigrations({
    db: oldDb,
    dbFile,
    backupsDir,
    migrations: SQLITE_MIGRATIONS.filter((m) => m.version <= MAIN_LAST_VERSION),
  });
  oldDb.exec(`
    INSERT INTO machines (machine_code, hc_machine_id, hc_session, last_hc_name, created_at) VALUES
      ('m1', 'hc-1', 'default', 'box-a', '2026-12-01T00:00:00.000Z');
    INSERT INTO board_events (kind, server_time, payload_json) VALUES
      ('fixture', '2026-12-01T00:00:01.000Z', '{}'), ('fixture', '2026-12-01T00:00:02.000Z', '{}');
    INSERT INTO hub_work_groups (work_group_id, project_id, issue_number, track, state, updated_at) VALUES
      ('wg-old-1', 'p1', 11, 'fast', 'working', '2026-12-01T00:00:00.000Z'),
      ('wg-old-2', 'p1', 12, 'fast', 'disbanded', '2026-12-01T00:00:00.000Z');
    INSERT INTO hub_events (event_id, queue_key, layer, trigger_event, project_id, work_group_id, payload_json, status, created_at) VALUES
      ('ev-1', 'q1', 'wg', 'fixture', 'p1', 'wg-old-1', '{"k":"v"}', 'processed', '2026-12-01T00:00:00.000Z');
  `);
  const before = counts(oldDb);
  expect(before).toMatchObject({ machines: 1, board_events: 2, hub_work_groups: 2, hub_events: 1 });
  expect(tables(oldDb)).not.toContain("hub_task_token_cursors");
  oldDb.close();

  const db = new DatabaseSync(dbFile);
  const result = runSqliteMigrations({ db, dbFile, backupsDir });
  expect(result.fromVersion).toBe(MAIN_LAST_VERSION);
  expect(result.appliedVersions[0], "新迁移版本号接在主干最后一条后面").toBe(MAIN_LAST_VERSION + 1);
  expect(result.appliedVersions).toEqual(
    [...result.appliedVersions.keys()].map((i) => MAIN_LAST_VERSION + 1 + i),
  );

  const after = counts(db);
  for (const [table, n] of Object.entries(before)) expect(after[table], `${table} 行数不变`).toBe(n);
  expect(Object.keys(after).length).toBeGreaterThan(Object.keys(before).length);

  expect(tables(db)).toContain("hub_task_token_cursors");
  expect(columns(db, "hub_task_token_cursors")).toEqual(
    expect.arrayContaining(["work_group_id", "role_instance_id", "byte_offset"]),
  );
  expect(db.prepare("SELECT work_group_id, state FROM hub_work_groups ORDER BY work_group_id").all()).toEqual([
    { work_group_id: "wg-old-1", state: "working" },
    { work_group_id: "wg-old-2", state: "disbanded" },
  ]);
  expect(db.prepare("SELECT event_id, work_group_id, payload_json FROM hub_events").all()).toEqual([
    { event_id: "ev-1", work_group_id: "wg-old-1", payload_json: '{"k":"v"}' },
  ]);

  // 新表可用：升级后的库能写能读账目，旧任务不受影响
  const acct = createSqliteTaskAccounting(db);
  acct.recordCounts("wg-old-1", { reworkRounds: 1 });
  acct.registerPostMergeIssue("wg-old-2");
  expect(acct.readTaskAccounting("wg-old-1")).toMatchObject({ reworkRounds: 1, postMergeIssues: 0 });
  expect(acct.readTaskAccounting("wg-old-2")).toMatchObject({ reworkRounds: 0, postMergeIssues: 1 });
  db.close();

  const reopened = new DatabaseSync(dbFile);
  expect(runSqliteMigrations({ db: reopened, dbFile, backupsDir }).appliedVersions, "再启动不重跑").toEqual([]);
  expect(createSqliteTaskAccounting(reopened).readTaskAccounting("wg-old-1")).toMatchObject({ reworkRounds: 1 });
  reopened.close();
});
