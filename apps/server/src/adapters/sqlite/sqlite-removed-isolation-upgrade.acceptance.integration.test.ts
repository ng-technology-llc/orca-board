// #343 验收预写，第 4 条：旧库升级（12-09 改单后的版本）。
// 夹具 sqlite-removed-isolation-upgrade.acceptance-fixture.sql 是在主干 544f227 上用当时的存储代码造的库导出的 SQL 文本，
// 停在当时的最高版本（15），全是假数据：
// - 单里列的：isolation_status 表和一行；四张前台表 front_gate_blocked（两行，一条待放行、一条已放行）、
//   front_gate_audit_log（两行）、front_gate_project_repos（一行）、front_gate_pushed_commits（两行）；
//   board_events 里三条带 agent.isolationMode 的 agent_upserted（序号 2、4、8，值分别是 owner_account_manual / ai_account / owner_account_degraded）、
//   两条 isolation_changed（序号 3、7）、两条 front_gate_changed（序号 5、9），都夹在中间；
// - 对照的：machines、agent_records、credentials、one_time_codes、conversation_sessions、staged_hook_assets 各有普通行，
//   board_events 里还有不带这个字段的 agent_upserted（序号 1，带父终端、角色、分组标签）、terminal_upserted、agent_removed、
//   terminal_removed（最后一条，序号 11）。
// 夹具里的建表、建索引语句压成了一行、关键字小写（SQLite 不分大小写，语义不变），免得跟 #342 的旧库夹具被重复代码检查当成重复。
// 夹具不靠运行时调要删的代码来造，删完代码照样能用；测试先核对夹具的校验和，夹具被改过就直接失败。
// 用新代码的存储入口 createSqliteStore 打开去升级，只看库里的内容和存储按序号重放的结果。
// 「升级后后台照常启动、事件流重放」那条要真起后台，后台入口不许从存储适配目录引用，放在
// apps/server/src/testing/removed-isolation-old-db-start.acceptance.integration.test.ts（同一份夹具，同样核对校验和）。
// 新迁移号接在主干最大号后面：只要求比夹具版本大（合入前主干上有了更大的号就顺延，这里不写死）。
// 本文件和夹具是本单验收预写的测试文件和夹具，按第 6 条搜索测试的例外不参与搜索。
// 放在存储适配目录、按 sqlite-* 起名：这里是允许直接用 node:sqlite 的位置。
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { createSqliteStore } from "../sqlite-store.ts";

const FIXTURE_FILE = join(import.meta.dirname, "sqlite-removed-isolation-upgrade.acceptance-fixture.sql");
const FIXTURE_SHA256 = "2eab6d8ef5cd5604b82383a542755d86d14cff7dfcdc42492a061ccb3ae99f62";
const FIXTURE_VERSION = 15;
const REMOVED_TABLE_ROWS: Readonly<Record<string, number>> = {
  isolation_status: 1,
  front_gate_blocked: 2,
  front_gate_audit_log: 2,
  front_gate_project_repos: 1,
  front_gate_pushed_commits: 2,
};
const REMOVED_TABLES = Object.keys(REMOVED_TABLE_ROWS);
const REMOVED_EVENT_SEQS: Readonly<Record<string, readonly number[]>> = {
  isolation_changed: [3, 7],
  front_gate_changed: [5, 9],
};
const REMOVED_EVENT_KINDS = Object.keys(REMOVED_EVENT_SEQS);
const REMOVED_FIELD = "isolationMode";
const FIELD_CARRYING_SEQS = [2, 4, 8] as const;
const LAST_FIXTURE_SEQ = 11;
const KEPT_FIXTURE_SEQS = [1, 2, 4, 6, 8, 10, 11] as const;
// 被删的字段、枚举值、事件类型：升级后库里任何一列的值里都不该再有。
const REMOVED_VALUE_MARKERS = [
  REMOVED_FIELD,
  ...REMOVED_EVENT_KINDS,
  "owner_account_manual",
  "owner_account_degraded",
  '"ai_account"',
] as const;
const CONTROL_TABLES = [
  "machines",
  "agent_records",
  "credentials",
  "one_time_codes",
  "conversation_sessions",
  "staged_hook_assets",
] as const;

const JsonObjectSchema = z.record(z.string(), z.unknown());
const SqliteMasterRowSchema = z.object({ type: z.string(), name: z.string(), tbl_name: z.string() });
const NameRowSchema = z.object({ name: z.string() });
const UserVersionSchema = z.object({ user_version: z.number().int() });
const EventRowSchema = z.object({ seq: z.number().int(), kind: z.string(), server_time: z.string(), payload_json: z.string() });
const CountSchema = z.object({ n: z.number().int() });
const ColumnRowSchema = z.object({ name: z.string() });

type EventRow = z.infer<typeof EventRowSchema>;

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function fixtureSql(): string {
  return readFileSync(FIXTURE_FILE, "utf8");
}

function openFixtureInMemory(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(fixtureSql());
  return db;
}

interface Workspace {
  readonly dbFile: string;
  readonly backupsDir: string;
}

function makeWorkspace(): Workspace {
  const root = mkdtempSync(join(tmpdir(), "orca-acceptance-343-upgrade-"));
  tempDirs.push(root);
  return { dbFile: join(root, "orca.sqlite"), backupsDir: join(root, "backups") };
}

function writeFixtureDb(dbFile: string): void {
  const db = new DatabaseSync(dbFile);
  try {
    db.exec(fixtureSql());
  } finally {
    db.close();
  }
}

function upgradeWithStore(ws: Workspace): void {
  createSqliteStore({ dbFile: ws.dbFile, backupsDir: ws.backupsDir }).close();
}

function prepareUpgradedDb(): { readonly ws: Workspace; readonly after: DatabaseSync } {
  const ws = makeWorkspace();
  writeFixtureDb(ws.dbFile);
  upgradeWithStore(ws);
  return { ws, after: new DatabaseSync(ws.dbFile, { readOnly: true }) };
}

function userVersion(db: DatabaseSync): number {
  return UserVersionSchema.parse(db.prepare("PRAGMA user_version").get()).user_version;
}

function masterEntriesFor(db: DatabaseSync, tables: readonly string[]): readonly string[] {
  return db
    .prepare("SELECT type, name, tbl_name FROM sqlite_master")
    .all()
    .map((row) => SqliteMasterRowSchema.parse(row))
    .filter((row) => tables.includes(row.name) || tables.includes(row.tbl_name))
    .map((row) => `${row.type}:${row.name}`);
}

function eventRows(db: DatabaseSync): readonly EventRow[] {
  return db
    .prepare("SELECT seq, kind, server_time, payload_json FROM board_events ORDER BY seq")
    .all()
    .map((row) => EventRowSchema.parse(row));
}

function tableRows(db: DatabaseSync, table: string): unknown[] {
  return db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all();
}

function withoutRemovedField(payload: Record<string, unknown>): Record<string, unknown> {
  const agent = payload["agent"];
  if (typeof agent !== "object" || agent === null) return payload;
  const rest = Object.fromEntries(Object.entries(JsonObjectSchema.parse(agent)).filter(([key]) => key !== REMOVED_FIELD));
  return { ...payload, agent: rest };
}

function count(db: DatabaseSync, sql: string): number {
  return CountSchema.parse(db.prepare(sql).get()).n;
}

function findRemovedMarkersInRow(table: string, columns: readonly string[], row: unknown): string[] {
  const record = JsonObjectSchema.parse(row);
  return columns.flatMap((column) => {
    const value = record[column];
    if (typeof value !== "string") return [];
    return REMOVED_VALUE_MARKERS.filter((marker) => value.includes(marker)).map((marker) => `${table}.${column} 含 ${marker}`);
  });
}

function findRemovedMarkers(db: DatabaseSync): string[] {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((row) => NameRowSchema.parse(row).name);
  return tables.flatMap((table) => {
    const columns = db.prepare(`PRAGMA table_info("${table}")`).all().map((row) => ColumnRowSchema.parse(row).name);
    return tableRows(db, table).flatMap((row) => findRemovedMarkersInRow(table, columns, row));
  });
}

it("criterion 4（夹具自检，守护用）：夹具没被改过，停在主干当时的最高版本，含单里列的表、行和事件", () => {
  expect(createHash("sha256").update(readFileSync(FIXTURE_FILE)).digest("hex")).toBe(FIXTURE_SHA256);
  const before = openFixtureInMemory();
  expect(userVersion(before)).toBe(FIXTURE_VERSION);
  for (const [table, rows] of Object.entries(REMOVED_TABLE_ROWS)) {
    expect(count(before, `SELECT COUNT(*) AS n FROM "${table}"`), table).toBe(rows);
  }
  const events = eventRows(before);
  for (const [kind, seqs] of Object.entries(REMOVED_EVENT_SEQS)) {
    expect(events.filter((e) => e.kind === kind).map((e) => e.seq), kind).toEqual([...seqs]);
  }
  expect(events.filter((e) => e.kind === "agent_upserted" && e.payload_json.includes(`"${REMOVED_FIELD}"`)).map((e) => e.seq)).toEqual([...FIELD_CARRYING_SEQS]);
  expect(events.at(-1)?.seq).toBe(LAST_FIXTURE_SEQ);
  for (const table of CONTROL_TABLES) {
    expect(tableRows(before, table).length, table).toBeGreaterThan(0);
  }
});

it("criterion 4：旧库升级后 isolation_status 和四张前台表（连同行和索引）都没了", () => {
  const { after } = prepareUpgradedDb();
  expect(masterEntriesFor(after, REMOVED_TABLES)).toEqual([]);
});

it("criterion 4：新迁移号接在夹具版本后面", () => {
  const { after } = prepareUpgradedDb();
  expect(userVersion(after)).toBeGreaterThan(FIXTURE_VERSION);
});

it("criterion 4：旧库升级后 isolation_changed、front_gate_changed 事件删掉，agent_upserted 里的 isolationMode 去掉，别的事件和序号原样", () => {
  const before = openFixtureInMemory();
  const { after } = prepareUpgradedDb();
  const expected = eventRows(before)
    .filter((row) => !REMOVED_EVENT_KINDS.includes(row.kind))
    .map((row) => ({ seq: row.seq, kind: row.kind, serverTime: row.server_time, payload: withoutRemovedField(parseJson(row.payload_json, JsonObjectSchema)) }));
  const actual = eventRows(after).map((row) => ({
    seq: row.seq,
    kind: row.kind,
    serverTime: row.server_time,
    payload: parseJson(row.payload_json, JsonObjectSchema),
  }));
  expect(actual).toEqual(expected);
});

it("criterion 4（守护用，现在就该过）：旧库升级后别的表的数据原样", () => {
  const before = openFixtureInMemory();
  const { after } = prepareUpgradedDb();
  for (const table of CONTROL_TABLES) {
    expect(tableRows(after, table), table).toEqual(tableRows(before, table));
  }
});

it("criterion 4：旧库升级后库里任何一张表的任何一列都不再含被删的字段、枚举值、事件类型", () => {
  const { after } = prepareUpgradedDb();
  const hits = findRemovedMarkers(after);
  expect(hits).toEqual([]);
});

it("criterion 4：升级后的库按序号重放全部事件，过存储的校验", () => {
  const ws = makeWorkspace();
  writeFixtureDb(ws.dbFile);
  const store = createSqliteStore({ dbFile: ws.dbFile, backupsDir: ws.backupsDir });
  try {
    const replayed = store.listBoardEventsAfter(0);
    expect(replayed.map((event) => event.seq)).toEqual([...KEPT_FIXTURE_SEQS]);
    expect(replayed.filter((event) => REMOVED_EVENT_KINDS.includes(event.kind))).toEqual([]);
    expect(JSON.stringify(replayed)).not.toContain(REMOVED_FIELD);
  } finally {
    store.close();
  }
});

it("criterion 4：新库从头建也没有这五张表，版本号跟旧库升级后的一样", () => {
  const fresh = makeWorkspace();
  upgradeWithStore(fresh);
  const freshDb = new DatabaseSync(fresh.dbFile, { readOnly: true });
  const { after } = prepareUpgradedDb();
  expect(masterEntriesFor(freshDb, REMOVED_TABLES)).toEqual([]);
  expect(userVersion(freshDb)).toBe(userVersion(after));
  expect(userVersion(freshDb)).toBeGreaterThan(FIXTURE_VERSION);
});
