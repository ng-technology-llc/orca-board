// #343 验收预写，第 4 条后半（12-09 改单后的版本）：旧库升级后后台照常启动，事件流按序号重放过校验。
// 用的夹具跟库层面那份测试是同一份：apps/server/src/adapters/sqlite/sqlite-removed-isolation-upgrade.acceptance-fixture.sql
// （主干 544f227 上造的库导出的 SQL 文本，停在版本 15，全是假数据，带被删的五张表和其中的行、三条带 AI 隔离字段的 agent_upserted、
// 序号 3、7 两条隔离状态变化事件和序号 5、9 两条前台变化事件，最后一条事件序号 11）。先核对校验和，夹具被改过就直接失败。
// 把夹具写成临时 ORCA_HOME 里后台的库文件：本目录不许直接用 node:sqlite，所以借存储入口 createSqliteStore 现成的 migrations 选项，
// 把夹具当成唯一一条「版本 15」迁移执行进去（去掉夹具里自带的事务和版本号三行，由迁移框架代办），库停在版本 15；
// 再真起后台（startServer，端口 0，进程内假 herdr-core）用新代码升级，
// 从序号 0 开始订阅事件流：要按序号重放出夹具里留下的 1、2、4、6、8、10、11，不出现被删的两种事件类型，也不带被删的字段。
// 库层面的检查（表、行、字段、别的数据原样、新库从头建）见上面那份夹具旁边的
// sqlite-removed-isolation-upgrade.acceptance.integration.test.ts。
// 本文件是 #343 验收预写的测试文件，按第 6 条搜索测试的例外不参与搜索。
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  AUTHORIZATION_HEADER,
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  parseJson,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import type { HerdrClientPort } from "../adapters/herdr-types.ts";
import { createSqliteStore } from "../adapters/sqlite-store.ts";
import { loadServerConfig, startServer, type RunningServer } from "../index.ts";

const FIXTURE_FILE = resolve(import.meta.dirname, "../adapters/sqlite/sqlite-removed-isolation-upgrade.acceptance-fixture.sql");
const FIXTURE_SHA256 = "2eab6d8ef5cd5604b82383a542755d86d14cff7dfcdc42492a061ccb3ae99f62";
const REMOVED_FIELD = "isolationMode";
const REMOVED_EVENT_KINDS: readonly unknown[] = ["isolation_changed", "front_gate_changed"];
const FIXTURE_VERSION = 15;
const FIXTURE_CONTROL_LINES = new Set(["BEGIN TRANSACTION;", "COMMIT;", `PRAGMA user_version = ${String(FIXTURE_VERSION)};`]);
const LAST_FIXTURE_SEQ = 11;
const KEPT_FIXTURE_SEQS = [1, 2, 4, 6, 8, 10, 11];
// 夹具里的事件时间都在这之前一小时内；把后台时钟拨到这里，免得按 24 小时保留期把夹具事件清掉。
const SERVER_NOW = "2026-12-08T10:00:00.000Z";

const JsonObjectSchema = z.record(z.string(), z.unknown());

const tempDirs: string[] = [];
const servers: RunningServer[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.stop();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function createStubHerdrClient(): HerdrClientPort {
  return {
    start: async (handlers) => {
      await handlers.onSnapshot({ source: "initial", seq: 1, terminals: [], machines: [] });
    },
    close: () => Promise.resolve(),
    isConnected: () => true,
    listTerminals: () => Promise.resolve({ terminals: [], hidden_finished: 0, machines: [] }),
    listMachines: () => Promise.resolve([]),
    execOnMachine: () => Promise.reject(new Error("no remote machines in this test")),
  };
}

function takeSseEvents(buffer: string, events: Array<Record<string, unknown>>): string {
  const lines = buffer.split("\n");
  const rest = lines.pop() ?? "";
  for (const line of lines) {
    const payload = line.startsWith("data:") ? line.slice("data:".length).trim() : "";
    if (payload.startsWith("{")) events.push(parseJson(payload, JsonObjectSchema));
  }
  return rest;
}

function reachedLastFixtureEvent(events: ReadonlyArray<Record<string, unknown>>): boolean {
  return events.some((e) => typeof e["seq"] === "number" && e["seq"] >= LAST_FIXTURE_SEQ);
}

// 读到夹具最后一条事件或流结束为止；流一直不给数据时由测试超时兜底判失败。
async function readReplayedEvents(server: RunningServer): Promise<ReadonlyArray<Record<string, unknown>>> {
  const ac = new AbortController();
  const events: Array<Record<string, unknown>> = [];
  try {
    const res = await fetch(`${server.baseUrl}/api/events?afterSeq=0`, {
      headers: { [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, [AUTHORIZATION_HEADER]: `Bearer ${server.ownerToken}` },
      signal: ac.signal,
    });
    expect(res.status).toBe(200);
    const reader = res.body?.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (reader !== undefined && !reachedLastFixtureEvent(events)) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (chunk.value instanceof Uint8Array) buffer = takeSseEvents(buffer + decoder.decode(chunk.value, { stream: true }), events);
    }
    await reader?.cancel();
  } finally {
    ac.abort();
  }
  return events;
}

it("criterion 4：旧库升级后后台照常启动，事件流按序号重放出夹具里留下的事件，不出现被删的事件类型和字段", async () => {
  const fixtureBytes = readFileSync(FIXTURE_FILE);
  expect(createHash("sha256").update(fixtureBytes).digest("hex")).toBe(FIXTURE_SHA256);

  const root = mkdtempSync(join(tmpdir(), "orca-acceptance-343-old-db-"));
  tempDirs.push(root);
  const homeDir = join(root, "home");
  mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  const env = { ORCA_HOME: join(root, "orca-home"), ORCA_PORT: "0" };
  const dbFile = loadServerConfig({ env, homeDir }).paths.dbFile;
  mkdirSync(dirname(dbFile), { recursive: true, mode: 0o700 });
  const fixtureLines = fixtureBytes.toString("utf8").split("\n");
  expect(fixtureLines.filter((line) => FIXTURE_CONTROL_LINES.has(line))).toHaveLength(FIXTURE_CONTROL_LINES.size);
  const fixtureBody = fixtureLines.filter((line) => !FIXTURE_CONTROL_LINES.has(line)).join("\n");
  createSqliteStore({
    dbFile,
    backupsDir: join(root, "fixture-backups"),
    migrations: [{ version: FIXTURE_VERSION, name: "acceptance_343_old_db_fixture", up: (db) => { db.exec(fixtureBody); } }],
  }).close();

  const server = await startServer({
    configOptions: { env, homeDir },
    herdrClient: createStubHerdrClient(),
    now: () => new Date(SERVER_NOW),
  });
  servers.push(server);
  expect((await fetch(`${server.baseUrl}/health`)).status).toBe(200);

  const events = await readReplayedEvents(server);
  const fixtureEvents = events.filter((e) => typeof e["seq"] === "number" && e["seq"] <= LAST_FIXTURE_SEQ && e["kind"] !== "snapshot");
  expect(fixtureEvents.map((e) => e["seq"]), JSON.stringify(events).slice(0, 2000)).toEqual(KEPT_FIXTURE_SEQS);
  expect(events.filter((e) => REMOVED_EVENT_KINDS.includes(e["kind"]))).toEqual([]);
  expect(JSON.stringify(events)).not.toContain(REMOVED_FIELD);
});
