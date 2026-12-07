import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AgentIdSchema,
  MachineCodeSchema,
  RemoteRepoProjectIdSchema,
  TerminalIdSchema,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { SQLITE_MIGRATIONS, type SqliteMigration } from "./sqlite-migrations.ts";
import { createSqliteStore } from "./sqlite-store.ts";

const createdDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

it("enables WAL + INCREMENTAL auto_vacuum and backs up via VACUUM INTO before migrating", () => {
  const dir = makeTempDir("orca-sqlite-");
  const dbFile = join(dir, "orca-board.sqlite");
  const backupsDir = join(dir, "backups");

  const v1Store = createSqliteStore({
    dbFile,
    backupsDir,
    migrations: SQLITE_MIGRATIONS,
    now: () => new Date("2026-12-06T10:00:00.000Z"),
  });
  expect(
    v1Store.ensureMachineCode({
      hcMachineId: "remote-uuid-1",
      hcSession: "default",
      hcName: "box-a",
      nowIso: "2026-12-06T10:00:00.000Z",
    }),
  ).toBe("m2");
  v1Store.close();

  const v2Migration: SqliteMigration = {
    version: 2,
    name: "add_test_marker_table",
    up(db: DatabaseSync): void {
      db.exec("CREATE TABLE migration_test_v2 (id INTEGER PRIMARY KEY) STRICT;");
    },
  };
  const v2Store = createSqliteStore({
    dbFile,
    backupsDir,
    migrations: [...SQLITE_MIGRATIONS, v2Migration],
    now: () => new Date("2026-12-06T11:00:00.000Z"),
  });
  const res = v2Store.getMigrationResult();
  expect(res.fromVersion).toBe(1);
  expect(res.toVersion).toBe(2);
  expect(res.backupPath).not.toBeNull();
  expect(existsSync(res.backupPath ?? "")).toBe(true);
  v2Store.close();

  const backupDb = new DatabaseSync(res.backupPath ?? "");
  expect(
    backupDb
      .prepare("SELECT machine_code FROM machines WHERE hc_machine_id = ?")
      .get("remote-uuid-1"),
  ).toEqual({ machine_code: "m2" });
  backupDb.close();

  const liveDb = new DatabaseSync(dbFile);
  expect(liveDb.prepare("PRAGMA auto_vacuum").get()).toEqual({ auto_vacuum: 2 });
  expect(liveDb.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
  liveDb.close();
});

it("refuses to open a database with a newer user_version", () => {
  const dir = makeTempDir("orca-sqlite-future-");
  const dbFile = join(dir, "future.sqlite");
  const db = new DatabaseSync(dbFile);
  db.exec("PRAGMA user_version = 99;");
  db.close();
  expect(() => createSqliteStore({ dbFile, backupsDir: join(dir, "backups") })).toThrow(
    /newer than supported schema version/u,
  );
});

it("strips agent activity before persisting board_events and keeps machine codes stable", () => {
  const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
  const c1 = store.ensureMachineCode({
    hcMachineId: "uuid-remote",
    hcSession: "",
    hcName: "laptop-old",
    nowIso: "2026-12-06T10:00:00.000Z",
  });
  const c2 = store.ensureMachineCode({
    hcMachineId: "uuid-remote",
    hcSession: "",
    hcName: "laptop-new",
    nowIso: "2026-12-06T10:01:00.000Z",
  });
  expect([c1, c2]).toEqual(["m2", "m2"]);

  const projectId = RemoteRepoProjectIdSchema.parse("repo:0123456789abcdef01234567");
  const appended = store.appendBoardEvent({
    kind: "agent_upserted",
    serverTime: "2026-12-06T10:02:00.000Z",
    project: { kind: "remote_repo", id: projectId, machineCode: null, name: "demo" },
    agent: {
      id: AgentIdSchema.parse("m2:t1"),
      terminalId: TerminalIdSchema.parse("m2:t1"),
      machineCode: MachineCodeSchema.parse("m2"),
      machineLabel: "laptop-new",
      projectId,
      name: "worker",
      provider: "claude_code",
      status: "working",
      waitingKind: null,
      statusSince: "2026-12-06T10:02:00.000Z",
      activity: "Approve Bash: secret_command_never_persist",
      turnSeq: 1,
    },
  });
  expect(appended).toMatchObject({ kind: "agent_upserted", agent: { activity: null } });
  expect(JSON.stringify(store.listBoardEventsAfter(0))).not.toContain("secret_command_never_persist");

  store.saveOneTimeCode({
    codeHash: "hash1",
    createdAt: "2026-12-06T10:00:00.000Z",
    expiresAt: "2026-12-06T10:01:00.000Z",
  });
  expect(store.consumeOneTimeCode("hash1", "2026-12-06T10:00:30.000Z")).toBe(true);
  expect(store.consumeOneTimeCode("hash1", "2026-12-06T10:00:31.000Z")).toBe(false);
  store.close();
});
