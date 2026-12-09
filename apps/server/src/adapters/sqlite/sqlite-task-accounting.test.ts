// #254（237-4c）验收预写：单任务记账读取器与落库接口，覆盖 4c①–4c⑤。
// 测试假定的导出名见提交说明；只测外面看得到的行为（返回值、读回的账目、库里的行）。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runSqliteMigrations } from "../sqlite-migrations.ts";
import { createSqliteTaskAccounting, type SqliteTaskAccounting } from "./sqlite-task-accounting.ts";

const MIB = 1024 * 1024;
const SLICE = 2 * MIB;

interface Usage {
  readonly input: number;
  readonly output: number;
  readonly cacheCreation: number;
  readonly cacheRead: number;
}

const NEEDLE = "ORCA_TRANSCRIPT_PROSE_需要保密的对话原文_7f3a91";

function sum(usages: readonly Usage[]): number {
  return usages.reduce((acc, u) => acc + u.input + u.output + u.cacheCreation + u.cacheRead, 0);
}

function usageFor(seed: number): Usage {
  return {
    input: (seed % 97) + 1,
    output: ((seed * 7) % 211) + 1,
    cacheCreation: (seed * 13) % 1000,
    cacheRead: (seed * 31) % 5000,
  };
}

function assistantLine(id: string, usage: Usage, padding: number, text = "好"): string {
  return JSON.stringify({
    type: "assistant",
    message: {
      id,
      role: "assistant",
      content: [{ type: "text", text: `${text}${"x".repeat(padding)}` }],
      usage: {
        input_tokens: usage.input,
        output_tokens: usage.output,
        cache_creation_input_tokens: usage.cacheCreation,
        cache_read_input_tokens: usage.cacheRead,
      },
    },
  });
}

function userLine(text: string): string {
  return JSON.stringify({ type: "user", message: { role: "user", content: text } });
}

interface BuiltTranscript {
  readonly text: string;
  readonly expectedTotal: number;
  readonly lineEnds: readonly number[]; // 每行（含 \n）结束的字节位置
}

function buildLargeTranscript(prefix: string): BuiltTranscript {
  const lines: string[] = [];
  const counted: Usage[] = [];
  let i = 0;
  let bytes = 0;
  while (bytes < 4.7 * MIB) {
    const usage = usageFor(i);
    const line = assistantLine(`${prefix}-msg-${String(i)}`, usage, 700 + (i % 50) * 3, "好好");
    lines.push(line);
    counted.push(usage);
    bytes += Buffer.byteLength(line) + 1;
    if (i % 10 === 3) {
      // 同一条消息流式写出的重复行：同 message.id，只该算一次
      lines.push(assistantLine(`${prefix}-msg-${String(i)}`, usage, 10));
      bytes += Buffer.byteLength(lines[lines.length - 1] ?? "") + 1;
    }
    if (i % 25 === 0) {
      lines.push(userLine("用户说了一句话 without usage"));
      bytes += Buffer.byteLength(lines[lines.length - 1] ?? "") + 1;
    }
    i += 1;
  }
  const text = `${lines.join("\n")}\n`;
  const lineEnds: number[] = [];
  let pos = 0;
  for (const line of lines) {
    pos += Buffer.byteLength(line) + 1;
    lineEnds.push(pos);
  }
  return { text, expectedTotal: sum(counted), lineEnds };
}

const TableNameRow = z.object({ name: z.string() });

function dumpAllTables(db: DatabaseSync): string {
  const names = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r) => TableNameRow.parse(r).name);
  const parts: string[] = [];
  for (const name of names) {
    for (const row of db.prepare(`SELECT * FROM "${name}"`).all()) {
      parts.push(JSON.stringify(row));
    }
  }
  return parts.join("\n");
}

let workDir = "";
let db: DatabaseSync;
let acct: SqliteTaskAccounting;
let seq = 0;

function transcriptPath(name: string): string {
  return join(workDir, "transcripts", name);
}

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), "orca-254-"));
  mkdirSync(join(workDir, "transcripts"));
});

afterAll(() => {
  if (workDir !== "") rmSync(workDir, { recursive: true, force: true });
});

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  runSqliteMigrations({ db, dbFile: ":memory:", backupsDir: join(workDir, `backups-${String(seq)}`) });
  seq += 1;
  acct = createSqliteTaskAccounting(db);
});

describe("#254 4c① 大文件按 2 MiB 分块、边界切在行中间", () => {
  it("#254 4c① 大于 4.5 MiB、2 MiB 边界在一行中间：连续增量读取后解析错误 0、累计 token 等于全文件逐行总和", async () => {
    const built = buildLargeTranscript("a");
    const file = transcriptPath("big.jsonl");
    writeFileSync(file, built.text);
    const size = statSync(file).size;
    expect(size).toBeGreaterThan(4.5 * MIB);
    const buf = readFileSync(file);
    expect(buf[SLICE - 1], "夹具自检：2 MiB 边界前一个字节不是换行").not.toBe(0x0a);
    expect(buf[SLICE], "夹具自检：2 MiB 边界处也不是换行（边界在一行中间）").not.toBe(0x0a);
    const lastNewlineBeforeBoundary = Math.max(...built.lineEnds.filter((e) => e <= SLICE));
    expect(lastNewlineBeforeBoundary).toBeLessThan(SLICE);

    const chunks = [await acct.readTranscriptDelta({ workGroupId: "wg-1", roleInstanceId: "ri-1", filePath: file })];
    while (chunks[chunks.length - 1]?.syncNeeded === true && chunks.length < 20) {
      chunks.push(await acct.readTranscriptDelta({ workGroupId: "wg-1", roleInstanceId: "ri-1", filePath: file }));
    }
    const calls = chunks.length;
    const parseErrors = chunks.reduce((n, c) => n + c.parseErrorCount, 0);
    const last = chunks[chunks.length - 1];
    expect(chunks[0]?.byteOffset, "第一块只推进到 2 MiB 之内最后一个换行之后").toBe(lastNewlineBeforeBoundary);
    expect(chunks[0]?.syncNeeded, "第一块没读到文件末尾，应继续").toBe(true);
    expect(last?.syncNeeded).toBe(false);
    expect(calls).toBeGreaterThanOrEqual(3);
    expect(parseErrors).toBe(0);
    expect(last?.byteOffset).toBe(size);

    const account = acct.readTaskAccounting("wg-1");
    expect(account?.totalTokens).toBe(built.expectedTotal);
    expect(account?.transcriptUnreadableCount).toBe(0);
    expect(account?.usageIncomplete).toBe(false);
  });
});

describe("#254 4c② 半行不越过上一个换行", () => {
  it("#254 4c② 先写无换行的半行：byte_offset 停在上一个换行；补齐后只计 1 次且不丢", async () => {
    const file = transcriptPath("half.jsonl");
    const l1 = assistantLine("h-1", usageFor(1), 20);
    const l2 = assistantLine("h-2", usageFor(2), 20);
    const cut = Math.floor(l2.length / 2);
    writeFileSync(file, `${l1}\n${l2.slice(0, cut)}`);
    const firstEnd = Buffer.byteLength(`${l1}\n`);

    const r1 = await acct.readTranscriptDelta({ workGroupId: "wg-2", roleInstanceId: "ri-1", filePath: file });
    expect(r1.byteOffset).toBe(firstEnd);
    expect(r1.parseErrorCount).toBe(0);
    expect(acct.readTaskAccounting("wg-2")?.totalTokens).toBe(sum([usageFor(1)]));

    const r1b = await acct.readTranscriptDelta({ workGroupId: "wg-2", roleInstanceId: "ri-1", filePath: file });
    expect(r1b.byteOffset, "半行还没补齐，再读一次偏移仍不动").toBe(firstEnd);
    expect(r1b.parseErrorCount).toBe(0);

    appendFileSync(file, `${l2.slice(cut)}\n`);
    const r2 = await acct.readTranscriptDelta({ workGroupId: "wg-2", roleInstanceId: "ri-1", filePath: file });
    expect(r2.parseErrorCount).toBe(0);
    expect(r2.byteOffset).toBe(statSync(file).size);
    expect(acct.readTaskAccounting("wg-2")?.totalTokens, "补齐后第 2 行恰好计 1 次").toBe(sum([usageFor(1), usageFor(2)]));

    await acct.readTranscriptDelta({ workGroupId: "wg-2", roleInstanceId: "ri-1", filePath: file });
    expect(acct.readTaskAccounting("wg-2")?.totalTokens, "再读一遍不重复累计").toBe(sum([usageFor(1), usageFor(2)]));
  });
});

describe("#254 4c③ 换代实例独立累计", () => {
  it("#254 4c③ 同槽位换代第 2 个 role_instance_id 从偏移 0 独立累计，不覆盖第 1 个实例账目", async () => {
    const fileA = transcriptPath("gen1.jsonl");
    const fileB = transcriptPath("gen2.jsonl");
    const a = [assistantLine("g1-1", usageFor(10), 30), assistantLine("g1-2", usageFor(11), 30)];
    const b = [assistantLine("g2-1", usageFor(20), 30), assistantLine("g2-2", usageFor(21), 30), assistantLine("g2-3", usageFor(22), 30)];
    writeFileSync(fileA, `${a.join("\n")}\n`);
    writeFileSync(fileB, `${b.join("\n")}\n`);

    const r1 = await acct.readTranscriptDelta({ workGroupId: "wg-3", roleInstanceId: "ri-gen1", filePath: fileA });
    expect(r1.byteOffset).toBe(statSync(fileA).size);
    const afterFirst = acct.readTaskAccounting("wg-3");
    const firstInstance = afterFirst?.instances.find((i) => i.roleInstanceId === "ri-gen1");
    expect(firstInstance?.totalTokens).toBe(sum([usageFor(10), usageFor(11)]));

    const r2 = await acct.readTranscriptDelta({ workGroupId: "wg-3", roleInstanceId: "ri-gen2", filePath: fileB });
    expect(r2.byteOffset, "第 2 个实例从 0 读起，读到自己文件末尾").toBe(statSync(fileB).size);

    const account = acct.readTaskAccounting("wg-3");
    expect(account?.instances).toHaveLength(2);
    expect(account?.instances.find((i) => i.roleInstanceId === "ri-gen1")?.totalTokens).toBe(sum([usageFor(10), usageFor(11)]));
    expect(account?.instances.find((i) => i.roleInstanceId === "ri-gen1")?.byteOffset).toBe(statSync(fileA).size);
    expect(account?.instances.find((i) => i.roleInstanceId === "ri-gen2")?.totalTokens).toBe(
      sum([usageFor(20), usageFor(21), usageFor(22)]),
    );
    expect(account?.totalTokens, "任务总数是两个实例之和").toBe(sum([usageFor(10), usageFor(11), usageFor(20), usageFor(21), usageFor(22)]));
  });
});

describe("#254 4c④ 对话文件不存在", () => {
  it("#254 4c④ 文件不存在：transcriptUnreadableCount 递增、usageIncomplete 为 true，绝不是 false 加 0 token", async () => {
    const missing = transcriptPath("does-not-exist.jsonl");
    const r1 = await acct.readTranscriptDelta({ workGroupId: "wg-4", roleInstanceId: "ri-1", filePath: missing });
    expect(r1.usageIncomplete).toBe(true);
    expect(r1.transcriptUnreadableCount).toBe(1);
    expect(r1.syncNeeded, "读不到不该无限续读").toBe(false);

    const account1 = acct.readTaskAccounting("wg-4");
    expect(account1?.usageIncomplete).toBe(true);
    expect(account1?.transcriptUnreadableCount).toBe(1);

    const r2 = await acct.readTranscriptDelta({ workGroupId: "wg-4", roleInstanceId: "ri-1", filePath: missing });
    expect(r2.transcriptUnreadableCount, "再读一次再递增").toBe(2);
    expect(r2.usageIncomplete).toBe(true);
    expect(acct.readTaskAccounting("wg-4")?.transcriptUnreadableCount).toBe(2);
  });

  it("#254 4c④ 不可读标记落了库：换一个读取器实例读同一个库仍然是 true", async () => {
    await acct.readTranscriptDelta({ workGroupId: "wg-4b", roleInstanceId: "ri-1", filePath: transcriptPath("nope.jsonl") });
    const again = createSqliteTaskAccounting(db).readTaskAccounting("wg-4b");
    expect(again?.usageIncomplete).toBe(true);
    expect(again?.transcriptUnreadableCount).toBe(1);
  });
});

describe("#254 4c⑤ 单任务账目接口", () => {
  it("#254 4c⑤ 按 workGroupId 精确返回累计 token、介入次数、用时、打回轮数、合入后问题数与不可读标记；库表与 hub_events 零处含对话原文", async () => {
    const file = transcriptPath("full.jsonl");
    const lines = [
      userLine(`请处理 ${NEEDLE}`),
      assistantLine("f-1", usageFor(1), 10, NEEDLE),
      assistantLine("f-2", usageFor(2), 10, NEEDLE),
      assistantLine("f-1", usageFor(1), 10, NEEDLE),
    ];
    writeFileSync(file, `${lines.join("\n")}\n`);
    await acct.readTranscriptDelta({ workGroupId: "wg-5", roleInstanceId: "ri-1", filePath: file });
    await acct.readTranscriptDelta({ workGroupId: "wg-5", roleInstanceId: "ri-2", filePath: transcriptPath("gone.jsonl") });

    acct.recordCounts("wg-5", { ownerInterventions: 1 });
    acct.recordCounts("wg-5", { ownerInterventions: 1, elapsedMs: 120_000, reworkRounds: 1 });
    acct.recordCounts("wg-5", { elapsedMs: 30_000, reworkRounds: 1 });
    acct.registerPostMergeIssue("wg-5");
    acct.registerPostMergeIssue("wg-5");
    acct.registerPostMergeIssue("wg-5");

    const account = acct.readTaskAccounting("wg-5");
    expect(account).toMatchObject({
      workGroupId: "wg-5",
      totalTokens: sum([usageFor(1), usageFor(2)]),
      ownerInterventions: 2,
      elapsedMs: 150_000,
      reworkRounds: 2,
      postMergeIssues: 3,
      transcriptUnreadableCount: 1,
      usageIncomplete: true,
    });

    expect(acct.readTaskAccounting("wg-other")?.totalTokens ?? 0, "别的任务不串账").toBe(0);
    const dump = dumpAllTables(db);
    expect(dump).not.toContain(NEEDLE);
    expect(dump).not.toContain("需要保密的对话原文");
    expect(dump).not.toContain("用户说了一句话");
    const hubEvents = db.prepare("SELECT * FROM hub_events").all();
    expect(JSON.stringify(hubEvents)).not.toContain(NEEDLE);
  });

  it("#254 4c⑤ 账目只增不减：合入后问题和各项计数是累加，读回不改变账目", () => {
    acct.recordCounts("wg-6", { reworkRounds: 1 });
    const before = acct.readTaskAccounting("wg-6");
    const again = acct.readTaskAccounting("wg-6");
    expect(again).toEqual(before);
    acct.registerPostMergeIssue("wg-6");
    expect(acct.readTaskAccounting("wg-6")).toMatchObject({ reworkRounds: 1, postMergeIssues: 1, usageIncomplete: false });
  });
});
