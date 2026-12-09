// #240 验收预写：B③。往 adapters/sqlite/ 的新迁移清单里加一条迁移，
// runSqliteMigrations 建新库时排在旧迁移之后按顺序跑到；旧库升级时这条只跑一次，已有表的行数不变。
// 「往新清单里加一条」的做法：在服务端迁移模块（../sqlite-migrations.ts）加载之前，把夹具迁移追加进新清单，
// 再加载迁移模块、用默认清单跑——和在新清单文件里多写一条等价，sqlite-migrations.ts 一行不动。
// 测试假定：新清单在 ./sqlite-migration-list.ts，导出名 SQLITE_FOLDER_MIGRATIONS，是普通（未冻结）数组，
// 元素和旧清单同形（version / name / up(db)），版本号接着旧清单往后排。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { SQLITE_FOLDER_MIGRATIONS } from "./sqlite-migration-list.ts";

// 主干上旧清单（sqlite-migrations.ts）最后一条迁移的版本号；旧清单以后不再加迁移。
const MAIN_LAST_VERSION = 8;
const FIXTURE_NAME = "acceptance_240_fixture";
const FIXTURE_TABLE = "acceptance_240_fixture";

const UserVersionRowSchema = z.object({ user_version: z.number().int() });
const TableNameRowSchema = z.object({ name: z.string() });
const CountRowSchema = z.object({ n: z.number().int() });

function readUserVersion(db: DatabaseSync): number {
  return UserVersionRowSchema.parse(db.prepare("PRAGMA user_version").get()).user_version;
}

function listTables(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => TableNameRowSchema.parse(row).name);
}

function countRowsPerTable(db: DatabaseSync): Record<string, number> {
  return Object.fromEntries(
    listTables(db).map((name) => [name, CountRowSchema.parse(db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get()).n]),
  );
}

function seedSampleRows(db: DatabaseSync): void {
  db.exec(`
    INSERT INTO machines (machine_code, hc_machine_id, hc_session, last_hc_name, created_at) VALUES
      ('m1', 'hc-machine-1', 'default', 'box-a', '2026-12-01T00:00:00.000Z'),
      ('m2', 'hc-machine-2', 'default', 'box-b', '2026-12-01T00:00:00.000Z');
    INSERT INTO board_events (kind, server_time, payload_json) VALUES
      ('fixture', '2026-12-01T00:00:01.000Z', '{}'),
      ('fixture', '2026-12-01T00:00:02.000Z', '{}'),
      ('fixture', '2026-12-01T00:00:03.000Z', '{}');
    INSERT INTO one_time_codes (code_hash, created_at, expires_at) VALUES
      ('code-hash-1', '2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
    INSERT INTO staged_hook_assets (agent_id, location, dir_path, created_at) VALUES
      ('agent-1', 'local', '/fixture/hooks/agent-1', '2026-12-01T00:00:00.000Z');
  `);
}

function versionsUpTo(last: number): number[] {
  const versions: number[] = [];
  for (let v = 1; v <= last; v += 1) versions.push(v);
  return versions;
}

function isAppendable<T>(list: readonly T[]): list is T[] {
  return !Object.isFrozen(list);
}

// 每跑一次夹具迁移，记下它开跑那一刻库的 user_version（证明它排在哪条之后）。
const fixtureRuns: number[] = [];
const fixtureVersion = Math.max(MAIN_LAST_VERSION, ...SQLITE_FOLDER_MIGRATIONS.map((m) => m.version)) + 1;
const fixtureMigration = {
  version: fixtureVersion,
  name: FIXTURE_NAME,
  up(db: DatabaseSync): void {
    fixtureRuns.push(readUserVersion(db));
    db.exec(`CREATE TABLE ${FIXTURE_TABLE} (id INTEGER PRIMARY KEY) STRICT`);
  },
};

const loadMigrations = () => import("../sqlite-migrations.ts");
let migrations: Awaited<ReturnType<typeof loadMigrations>>;
let workDir = "";

beforeAll(async () => {
  if (!isAppendable(SQLITE_FOLDER_MIGRATIONS)) {
    throw new Error("新清单 SQLITE_FOLDER_MIGRATIONS 被冻结了，测试没法模拟「往新清单里加一条迁移」");
  }
  SQLITE_FOLDER_MIGRATIONS.push(fixtureMigration);
  migrations = await loadMigrations();
  workDir = mkdtempSync(join(tmpdir(), "orca-240-b3-"));
});

beforeEach(() => {
  fixtureRuns.length = 0;
});

afterAll(() => {
  if (workDir !== "") rmSync(workDir, { recursive: true, force: true });
});

it("#240 B③ 新库：往新清单加的一条迁移，runSqliteMigrations 建新库时排在旧迁移之后、按版本顺序跑到", () => {
  const db = new DatabaseSync(":memory:");
  const result = migrations.runSqliteMigrations({ db, dbFile: ":memory:", backupsDir: join(workDir, "backups-new") });

  expect(result.fromVersion).toBe(0);
  expect(result.appliedVersions, "建新库应从 1 起按顺序一条不落跑到新清单里的这条").toEqual(
    versionsUpTo(fixtureVersion),
  );
  expect(result.toVersion).toBe(fixtureVersion);
  expect(fixtureRuns, "新清单里的这条应恰好跑一次，且在前面所有迁移跑完之后").toEqual([fixtureVersion - 1]);
  expect(readUserVersion(db)).toBe(fixtureVersion);
  expect(listTables(db)).toContain(FIXTURE_TABLE);
  db.close();
});

it("#240 B③ 旧库升级：新清单里的迁移只跑一次，已有表的行数不变", () => {
  const dbFile = join(workDir, "old.sqlite");
  const backupsDir = join(workDir, "backups-old");

  const oldDb = new DatabaseSync(dbFile);
  migrations.runSqliteMigrations({
    db: oldDb,
    dbFile,
    backupsDir,
    migrations: migrations.SQLITE_MIGRATIONS.filter((m) => m.name !== FIXTURE_NAME),
  });
  expect(readUserVersion(oldDb), "旧库应停在新清单这条之前").toBe(fixtureVersion - 1);
  seedSampleRows(oldDb);
  const before = countRowsPerTable(oldDb);
  expect(before).toMatchObject({ machines: 2, board_events: 3, one_time_codes: 1, staged_hook_assets: 1 });
  oldDb.close();

  const upgradedDb = new DatabaseSync(dbFile);
  const first = migrations.runSqliteMigrations({ db: upgradedDb, dbFile, backupsDir });
  expect(first.fromVersion).toBe(fixtureVersion - 1);
  expect(first.appliedVersions).toEqual([fixtureVersion]);
  expect(countRowsPerTable(upgradedDb), "已有表行数不变，只多出夹具建的空表").toEqual({ ...before, [FIXTURE_TABLE]: 0 });
  upgradedDb.close();

  const reopenedDb = new DatabaseSync(dbFile);
  const second = migrations.runSqliteMigrations({ db: reopenedDb, dbFile, backupsDir });
  expect(second.appliedVersions, "再次启动不应重跑").toEqual([]);
  expect(fixtureRuns, "整个升级过程中新迁移只跑一次").toEqual([fixtureVersion - 1]);
  expect(countRowsPerTable(reopenedDb)).toEqual({ ...before, [FIXTURE_TABLE]: 0 });
  reopenedDb.close();
});
