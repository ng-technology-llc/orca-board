// #261（237-3b）通用②：hub_known_facts 改主键（重建表）的升级测试。
// 用主干现有迁移（版本 1..8）造旧库、放样例行，升级到新版后已有行数和关键字段不变，旧行 commit_sha 为空串，
// 新主键 (scope_key, fact_category, commit_sha) 生效。
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { z } from "zod";
import { SQLITE_MIGRATIONS, runSqliteMigrations } from "../sqlite-migrations.ts";

const MAIN_LAST_VERSION = 9;

const TableNameRowSchema = z.object({ name: z.string() });
const CountRowSchema = z.object({ n: z.number().int() });
const VersionRowSchema = z.object({ user_version: z.number().int() });
const PkColumnSchema = z.object({ name: z.string(), pk: z.number().int() });
const IndexListSchema = z.object({ name: z.string() });
const IndexColumnSchema = z.object({ name: z.string() });
const FactRowSchema = z.object({
  scope_key: z.string(),
  fact_category: z.string(),
  fact_event: z.string(),
  subject_key: z.string(),
  project_id: z.string(),
  work_group_id: z.string().nullable(),
  issue_number: z.number().int().nullable(),
  payload_json: z.string(),
  observed_at: z.string(),
  commit_sha: z.string(),
});

function openOldDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  runSqliteMigrations({
    db, dbFile: ":memory:", backupsDir: "",
    migrations: SQLITE_MIGRATIONS.filter((m) => m.version <= MAIN_LAST_VERSION),
  });
  return db;
}

function seedOldRows(db: DatabaseSync): void {
  db.exec(`
    INSERT INTO hub_known_facts (scope_key, fact_category, fact_event, subject_key, project_id, work_group_id, issue_number, payload_json, observed_at) VALUES
      ('st:wg-1:101', 'ci_result', 'ci_passed', '501:sha_old', 'repo:p1', 'wg-1', 101, '{"headSha":"sha_old"}', '2026-12-01T00:00:01.000Z'),
      ('st:wg-1:101', 'pr_merge', 'pr_merged', '501:sha_old', 'repo:p1', 'wg-1', 101, '{}', '2026-12-01T00:00:02.000Z'),
      ('st:wg-2:102', 'ci_result', 'ci_failed', '502:sha_x', 'repo:p1', 'wg-2', 102, '{"n":2}', '2026-12-01T00:00:03.000Z'),
      ('wg:wg-1', 'owner_plan_approved', 'owner_plan_approved', 'plan:1', 'repo:p1', 'wg-1', NULL, '{"by":"owner"}', '2026-12-01T00:00:04.000Z'),
      ('proj:repo:p1', 'liaison_rotation_due', 'liaison_rotation_due', 'rot:1', 'repo:p1', NULL, NULL, '{}', '2026-12-01T00:00:05.000Z');
    INSERT INTO hub_work_groups (work_group_id, project_id, issue_number, track, state, updated_at) VALUES
      ('wg-1', 'repo:p1', 101, 'full', 'executing', '2026-12-01T00:00:00.000Z'),
      ('wg-2', 'repo:p1', 102, 'full', 'executing', '2026-12-01T00:00:00.000Z');
    INSERT INTO hub_sub_tasks (work_group_id, issue_number, project_id, state, pr_number, head_sha, updated_at) VALUES
      ('wg-1', 101, 'repo:p1', 'awaiting_ci', 501, 'sha_old', '2026-12-01T00:00:00.000Z');
  `);
}

function countRowsPerTable(db: DatabaseSync): Record<string, number> {
  const names = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => TableNameRowSchema.parse(r).name);
  return Object.fromEntries(
    names.map((name) => [name, CountRowSchema.parse(db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get()).n]),
  );
}

function readFacts(db: DatabaseSync, withCommit: boolean): z.infer<typeof FactRowSchema>[] {
  const sql = withCommit
    ? "SELECT * FROM hub_known_facts ORDER BY scope_key, fact_category"
    : "SELECT *, '' AS commit_sha FROM hub_known_facts ORDER BY scope_key, fact_category";
  return db.prepare(sql).all().map((r) => FactRowSchema.parse(r));
}

it("#261 通用② 旧库（主干迁移 1..8）带样例行升级：已有行数和关键字段不变，旧行 commit_sha 置空串，别的表行数不变", () => {
  const db = openOldDb();
  try {
    seedOldRows(db);
    const rowsBefore = countRowsPerTable(db);
    const factsBefore = readFacts(db, false);
    expect(factsBefore.length).toBe(5);

    const result = runSqliteMigrations({ db, dbFile: ":memory:", backupsDir: "" });
    expect(result.fromVersion).toBe(MAIN_LAST_VERSION);
    expect(result.toVersion).toBeGreaterThan(MAIN_LAST_VERSION);
    expect(VersionRowSchema.parse(db.prepare("PRAGMA user_version").get()).user_version).toBe(result.toVersion);

    expect(countRowsPerTable(db)).toEqual({ ...rowsBefore, hub_retiring_role_instances: 0, front_gate_pushed_commits: 0, hub_counter_groups: 0, hub_scope_locks: 0, hub_fast_lane_tasks: 0, hub_sealed_acceptance_tests: 0, hub_fast_lane_decisions: 0 });
    const factsAfter = readFacts(db, true);
    expect(factsAfter).toEqual(factsBefore);
    expect(factsAfter.every((f) => f.commit_sha === "")).toBe(true);
  } finally {
    db.close();
  }
});

it("#261 3b 升级后 hub_known_facts 主键为 (scope_key, fact_category, commit_sha)：同类不同提交可并存，同提交重复被拒，按范围查询的索引还在", () => {
  const db = openOldDb();
  try {
    seedOldRows(db);
    runSqliteMigrations({ db, dbFile: ":memory:", backupsDir: "" });

    const pk = db
      .prepare("SELECT name, pk FROM pragma_table_info('hub_known_facts') WHERE pk > 0 ORDER BY pk")
      .all()
      .map((r) => PkColumnSchema.parse(r).name);
    expect(pk).toEqual(["scope_key", "fact_category", "commit_sha"]);

    const insert = db.prepare(
      "INSERT INTO hub_known_facts (scope_key, fact_category, fact_event, subject_key, project_id, work_group_id, issue_number, payload_json, observed_at, commit_sha) VALUES ('st:wg-9:9', 'ci_result', 'ci_passed', ?, 'repo:p1', 'wg-9', 9, '{}', '2026-12-02T00:00:00.000Z', ?)",
    );
    insert.run("9:sha_A", "sha_A");
    insert.run("9:sha_B", "sha_B");
    expect(() => insert.run("9:sha_B", "sha_B")).toThrow();
    expect(
      CountRowSchema.parse(db.prepare("SELECT COUNT(*) AS n FROM hub_known_facts WHERE scope_key = 'st:wg-9:9'").get()).n,
    ).toBe(2);

    const indexes = db.prepare("SELECT name FROM pragma_index_list('hub_known_facts')").all().map((r) => IndexListSchema.parse(r).name);
    const scopeIndexed = indexes.some((name) => {
      const first = db.prepare(`SELECT name FROM pragma_index_info('${name.replaceAll("'", "''")}') ORDER BY seqno LIMIT 1`).get();
      return first !== undefined && IndexColumnSchema.parse(first).name === "scope_key";
    });
    expect(scopeIndexed).toBe(true);
  } finally {
    db.close();
  }
});

it("#261 通用② 新建库（从零跑全部迁移）的 hub_known_facts 同样带 commit_sha 并以三列为主键", () => {
  const db = new DatabaseSync(":memory:");
  try {
    runSqliteMigrations({ db, dbFile: ":memory:", backupsDir: "" });
    const pk = db
      .prepare("SELECT name, pk FROM pragma_table_info('hub_known_facts') WHERE pk > 0 ORDER BY pk")
      .all()
      .map((r) => PkColumnSchema.parse(r).name);
    expect(pk).toEqual(["scope_key", "fact_category", "commit_sha"]);
  } finally {
    db.close();
  }
});
