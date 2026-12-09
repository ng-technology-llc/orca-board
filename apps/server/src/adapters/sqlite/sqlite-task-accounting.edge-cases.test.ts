import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { runSqliteMigrations } from "../sqlite-migrations.ts";
import { createSqliteTaskAccounting, type SqliteTaskAccounting } from "./sqlite-task-accounting.ts";

let workDir = "";
let db: DatabaseSync;
let acct: SqliteTaskAccounting;
let seq = 0;

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), "orca-254-edge-"));
  mkdirSync(join(workDir, "transcripts"));
});

afterAll(() => {
  if (workDir !== "") rmSync(workDir, { recursive: true, force: true });
});

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runSqliteMigrations({ db, dbFile: ":memory:", backupsDir: join(workDir, `b-${String(seq)}`) });
  seq += 1;
  acct = createSqliteTaskAccounting(db);
});

it("counts corrupt JSON lines in parseErrorCount while keeping valid lines and ignoring sidechain/meta", async () => {
  const file = join(workDir, "transcripts", "mixed.jsonl");
  const valid = JSON.stringify({
    type: "assistant",
    message: {
      id: "m1",
      usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 2, cache_read_input_tokens: 3 },
    },
  });
  const sidechain = JSON.stringify({
    type: "assistant",
    isSidechain: true,
    message: { id: "m-side", usage: { input_tokens: 999, output_tokens: 999 } },
  });
  const agyLine = JSON.stringify({
    type: "PLANNER_RESPONSE",
    input_tokens: 100,
    output_tokens: 20,
    cache_read_tokens: 5,
  });
  writeFileSync(file, `${valid}\n{not valid json\n${sidechain}\n\n${agyLine}\n`);

  const res = await acct.readTranscriptDelta({ workGroupId: "wg-e1", roleInstanceId: "ri-1", filePath: file });
  expect(res.parseErrorCount).toBe(1);
  expect(res.usageIncomplete).toBe(false);
  expect(res.syncNeeded).toBe(false);
  expect(acct.readTaskAccounting("wg-e1")?.totalTokens).toBe(145);
});

it("keeps usageIncomplete sticky once any instance is unreadable", async () => {
  const validFile = join(workDir, "transcripts", "ok.jsonl");
  writeFileSync(
    validFile,
    `${JSON.stringify({ type: "assistant", message: { id: "ok-1", usage: { input_tokens: 12, output_tokens: 8 } } })}\n`,
  );

  const rBad = await acct.readTranscriptDelta({
    workGroupId: "wg-e2",
    roleInstanceId: "ri-bad",
    filePath: join(workDir, "transcripts", "missing.jsonl"),
  });
  expect(rBad.usageIncomplete).toBe(true);
  expect(rBad.transcriptUnreadableCount).toBe(1);

  const rGood = await acct.readTranscriptDelta({
    workGroupId: "wg-e2",
    roleInstanceId: "ri-good",
    filePath: validFile,
  });
  expect(rGood.usageIncomplete).toBe(true);
  expect(rGood.transcriptUnreadableCount).toBe(1);
  expect(acct.readTaskAccounting("wg-e2")).toMatchObject({
    totalTokens: 20,
    usageIncomplete: true,
    transcriptUnreadableCount: 1,
  });
});

it("supports nested outer SQLite transactions via SAVEPOINT and rejects negative counts", () => {
  db.exec("BEGIN IMMEDIATE");
  acct.recordCounts("wg-e3", { ownerInterventions: 2, elapsedMs: 500 });
  acct.registerPostMergeIssue("wg-e3");
  db.exec("ROLLBACK");
  expect(acct.readTaskAccounting("wg-e3")).toBeNull();

  db.exec("BEGIN IMMEDIATE");
  acct.recordCounts("wg-e3", { ownerInterventions: 1, reworkRounds: 2 });
  acct.registerPostMergeIssue("wg-e3");
  db.exec("COMMIT");
  expect(acct.readTaskAccounting("wg-e3")).toMatchObject({
    ownerInterventions: 1,
    reworkRounds: 2,
    postMergeIssues: 1,
  });

  expect(() => {
    acct.recordCounts("wg-e3", { reworkRounds: -1 });
  }).toThrow();
});

it("handles empty transcript file without marking usageIncomplete", async () => {
  const emptyFile = join(workDir, "transcripts", "empty.jsonl");
  writeFileSync(emptyFile, "");
  const res = await acct.readTranscriptDelta({ workGroupId: "wg-e4", roleInstanceId: "ri-1", filePath: emptyFile });
  expect(res).toEqual({
    byteOffset: 0,
    syncNeeded: false,
    parseErrorCount: 0,
    usageIncomplete: false,
    transcriptUnreadableCount: 0,
  });
});
