// #259 验收预写：通用②（升级测试）。用主干现有迁移（版本 1~8）造旧库，hub_roles 放样例行，
// 升级后已有行数与关键字段不变，hub_roles 新列有默认值，退役表 hub_retiring_role_instances 建好且为空。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { z } from "zod";
import { SQLITE_MIGRATIONS, runSqliteMigrations } from "../sqlite-migrations.ts";

const MAIN_LAST_VERSION = 8;
const CountRow = z.object({ n: z.number().int() });
const ColumnRow = z.object({ name: z.string() });
const VersionRow = z.object({ user_version: z.number().int() });
const NewColumns = z.object({
  instance_generation: z.number().int(), spawn_reason: z.string(), allow_unisolated_fallback: z.number().int(),
});
const RETIRING_COLUMNS = [
  "role_instance_id", "agent_id", "terminal_id", "role_slot_key", "work_group_id",
  "stop_reason", "stop_completed", "token_sync_done", "retry_count", "next_retry_at",
] as const;

let workDir = "";

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), "orca-259-mig-"));
});

afterAll(() => {
  if (workDir !== "") rmSync(workDir, { recursive: true, force: true });
});

function seedHubRoles(db: DatabaseSync): void {
  const insert = db.prepare(`INSERT INTO hub_roles (
    role_slot_key, project_id, work_group_id, issue_number, role, agent_id, terminal_id, desired_state, confirmed_state,
    started_at, timeout_at, wake_count, max_wake_count, bypass_turn_count, max_bypass_turn_count, last_observed_turn,
    expected_hub_turns, active_hub_turn, action_retry_count, updated_at
  ) VALUES (?, 'repo:0123456789abcdef01234567', 'm1:wg-1', ?, ?, ?, ?, 'running', 'running',
    '2026-12-01T00:00:00.000Z', '2026-12-01T06:00:00.000Z', ?, 6, 0, 2, 0, 0, 0, ?, '2026-12-01T00:00:00.000Z')`);
  insert.run("slot:a", 101, "worker", "m1:agent-a", "m1:term-a", 3, 1);
  insert.run("slot:b", 102, "verifier", null, null, 0, 0);
}

function columnsOf(db: DatabaseSync, table: string): string[] {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((r) => ColumnRow.parse(r).name);
}

it("#259 通用② hub_roles 已有行升级后行数、关键字段不变，新列有默认值，退役表在", () => {
  const dbFile = join(workDir, "old.sqlite");
  const backupsDir = join(workDir, "backups");
  const oldDb = new DatabaseSync(dbFile);
  runSqliteMigrations({
    db: oldDb, dbFile, backupsDir, migrations: SQLITE_MIGRATIONS.filter((m) => m.version <= MAIN_LAST_VERSION),
  });
  expect(VersionRow.parse(oldDb.prepare("PRAGMA user_version").get()).user_version).toBe(MAIN_LAST_VERSION);
  seedHubRoles(oldDb);
  oldDb.close();

  const db = new DatabaseSync(dbFile);
  const result = runSqliteMigrations({ db, dbFile, backupsDir });
  expect(result.fromVersion).toBe(MAIN_LAST_VERSION);
  expect(result.appliedVersions[0], "新迁移的版本号接在主干最后一条后面").toBe(MAIN_LAST_VERSION + 1);

  expect(CountRow.parse(db.prepare("SELECT COUNT(*) AS n FROM hub_roles").get()).n).toBe(2);
  const rowA = db.prepare("SELECT * FROM hub_roles WHERE role_slot_key = 'slot:a'").get();
  expect(rowA).toMatchObject({
    role: "worker", agent_id: "m1:agent-a", terminal_id: "m1:term-a", desired_state: "running",
    confirmed_state: "running", wake_count: 3, action_retry_count: 1, issue_number: 101,
  });
  const rowB = db.prepare("SELECT * FROM hub_roles WHERE role_slot_key = 'slot:b'").get();
  expect(rowB).toMatchObject({ role: "verifier", agent_id: null, issue_number: 102, action_retry_count: 0 });

  for (const row of [rowA, rowB]) {
    const added = NewColumns.parse(row);
    expect(added).toMatchObject({ spawn_reason: "initial", allow_unisolated_fallback: 0 });
    expect(added.instance_generation).toBeGreaterThanOrEqual(0);
  }
  expect(columnsOf(db, "hub_retiring_role_instances")).toEqual(expect.arrayContaining([...RETIRING_COLUMNS]));
  expect(CountRow.parse(db.prepare("SELECT COUNT(*) AS n FROM hub_retiring_role_instances").get()).n).toBe(0);
  db.close();
});
