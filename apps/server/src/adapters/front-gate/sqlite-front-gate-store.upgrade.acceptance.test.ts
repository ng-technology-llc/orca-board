// #242 验收预写：通用②。用主干现有迁移（到 user_version 8 为止）造一份旧库，前台已有三张表各放样例行，
// 再按后台正常开库的路子升级到新版：已有行数和关键字段不变，新表 front_gate_pushed_commits 在。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { FrontGateBlockIdSchema, RemoteRepoProjectIdSchema } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { SQLITE_MIGRATIONS, runSqliteMigrations } from "../sqlite-migrations.ts";
import { createSqliteStoreBundle } from "../sqlite-store-bundle.ts";

/** 主干（a6d0708）最后一个迁移的版本号；旧库只跑到这里。 */
const MAINLINE_SCHEMA_VERSION = 8;
const NEW_TABLE = "front_gate_pushed_commits";
const PROJECT_ID = RemoteRepoProjectIdSchema.parse("repo:0123456789abcdef01234567");
const BLOCK_ID = FrontGateBlockIdSchema.parse("fgb:upgrade-sample-0001");

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

const EXISTING_FRONT_GATE_TABLES = {
  front_gate_blocked: "id",
  front_gate_audit_log: "id",
  front_gate_project_repos: "project_id",
} as const;

type TableName = keyof typeof EXISTING_FRONT_GATE_TABLES;
const TABLE_NAMES: readonly TableName[] = ["front_gate_blocked", "front_gate_audit_log", "front_gate_project_repos"];
const RowsSchema = z.array(z.record(z.string(), z.unknown()));
const UserVersionSchema = z.object({ user_version: z.number().int() });
const NameRowsSchema = z.array(z.object({ name: z.string() }));

function seedOldFrontGateRows(db: DatabaseSync): void {
  db.prepare(
    `INSERT INTO front_gate_blocked (
      id, created_at, status, channel, action, project_id, actor_kind, actor_label, actor_scope,
      target_summary, content_fingerprint, allowable, findings_json, approved_at, approved_by, consumed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    BLOCK_ID, "2026-12-01T10:00:00.000Z", "approved", "git_push", "push_branch", PROJECT_ID,
    "role", "worker", "role:worker:m2", "acme/demo@feat/x", "f".repeat(64), 1,
    JSON.stringify([{ category: "protected_workflow_or_check_config", location: "commit:abcdef0:path", allowable: true }]),
    "2026-12-01T10:05:00.000Z", "owner", null,
  );
  db.prepare(
    `INSERT INTO front_gate_audit_log (
      id, event_type, created_at, actor_kind, actor_label, project_id, channel, action,
      categories_json, locations_json, content_fingerprint, block_id, approved_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "fga_upgrade_sample_0001", "allowed_clean", "2026-12-01T09:00:00.000Z", "role", "worker", PROJECT_ID,
    "git_push", "push_branch", "[]", "[]", "e".repeat(64), null, null,
  );
  db.prepare(
    `INSERT INTO front_gate_audit_log (
      id, event_type, created_at, actor_kind, actor_label, project_id, channel, action,
      categories_json, locations_json, content_fingerprint, block_id, approved_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "fga_upgrade_sample_0002", "approved", "2026-12-01T10:05:00.000Z", "owner", "owner", PROJECT_ID,
    "git_push", "push_branch", JSON.stringify(["protected_workflow_or_check_config"]),
    JSON.stringify(["commit:abcdef0:path"]), "f".repeat(64), BLOCK_ID, "owner",
  );
  db.prepare(
    "INSERT INTO front_gate_project_repos (project_id, github_repo, remote_url, updated_at) VALUES (?, ?, ?, ?)",
  ).run(PROJECT_ID, "acme/demo", "https://github.com/acme/demo.git", "2026-12-01T08:00:00.000Z");
}

function readTable(db: DatabaseSync, table: TableName, columns?: readonly string[]): Array<Record<string, unknown>> {
  const select = columns === undefined ? "*" : columns.map((c) => `"${c}"`).join(", ");
  return RowsSchema.parse(
    db.prepare(`SELECT ${select} FROM ${table} ORDER BY ${EXISTING_FRONT_GATE_TABLES[table]}`).all(),
  );
}

function listTables(db: DatabaseSync): readonly string[] {
  return NameRowsSchema.parse(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()).map(
    (row) => row.name,
  );
}

function buildMainlineOldDb(): { readonly dbFile: string; readonly backupsDir: string } {
  const root = mkdtempSync(join(tmpdir(), "orca-fg-upgrade-"));
  tempDirs.push(root);
  const dbFile = join(root, "orca-board.sqlite");
  const backupsDir = join(root, "backups");
  const db = new DatabaseSync(dbFile);
  try {
    runSqliteMigrations({
      db, dbFile, backupsDir,
      migrations: SQLITE_MIGRATIONS.filter((m) => m.version <= MAINLINE_SCHEMA_VERSION),
    });
    seedOldFrontGateRows(db);
  } finally {
    db.close();
  }
  return { dbFile, backupsDir };
}

it("#242 通用② 主干迁移造的旧库（前台三张表有样例行）升级到新版后：行数和关键字段不变，新表 front_gate_pushed_commits 在", () => {
  const { dbFile, backupsDir } = buildMainlineOldDb();
  const before = new Map<TableName, Array<Record<string, unknown>>>();
  const oldDb = new DatabaseSync(dbFile, { readOnly: true });
  try {
    // 旧库确实是旧的：停在主干版本、还没有新表，否则下面的「升级」什么也没证明。
    expect(UserVersionSchema.parse(oldDb.prepare("PRAGMA user_version").get()).user_version).toBe(MAINLINE_SCHEMA_VERSION);
    expect(listTables(oldDb)).not.toContain(NEW_TABLE);
    for (const table of TABLE_NAMES) {
      const rows = readTable(oldDb, table);
      expect(rows.length).toBeGreaterThan(0);
      before.set(table, rows);
    }
  } finally {
    oldDb.close();
  }

  const bundle = createSqliteStoreBundle({ dbFile, backupsDir });
  try {
    expect(bundle.frontGateStore.getProjectRepo(PROJECT_ID)).toEqual({
      projectId: PROJECT_ID, githubRepo: "acme/demo", remoteUrl: "https://github.com/acme/demo.git",
    });
    expect(bundle.frontGateStore.getBlockedItem(BLOCK_ID)).toMatchObject({ id: BLOCK_ID, status: "approved", allowable: true });
    expect(bundle.frontGateStore.listAuditEntries(10).map((e) => e.id).sort()).toEqual([
      "fga_upgrade_sample_0001", "fga_upgrade_sample_0002",
    ]);
  } finally {
    bundle.store.close();
  }

  const upgraded = new DatabaseSync(dbFile, { readOnly: true });
  try {
    expect(listTables(upgraded)).toContain(NEW_TABLE);
    for (const [table, oldRows] of before) {
      const oldColumns = Object.keys(oldRows[0] ?? {});
      expect(readTable(upgraded, table, oldColumns)).toEqual(oldRows);
    }
  } finally {
    upgraded.close();
  }
});
