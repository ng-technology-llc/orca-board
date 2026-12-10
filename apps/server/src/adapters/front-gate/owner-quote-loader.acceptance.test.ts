// #318 验收预写（307-1）：前台这边。#308 删前台时本文件随 adapters/front-gate/ 一起删。
// 工人要照着提供：@orca-board/leak-scan 导出
//   extractOwnerMessagesFromConversation(format: "claude_code" | "agy", content: string): readonly string[]
// （content 是一份对话文件的全文；返回交办人打的话，按先后、去首尾空白、空的不收），
// 前台读取器 owner-quote-loader.ts 改为从 @orca-board/leak-scan 调这个函数；原话比对那组测试挪走时测试名保持原样。
// 标「main already green」的是守住现有行为的回归检查，现在就该过。期望值是用 main c7deb65 跑出来的。夹具里的原话全是自造的。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as contract from "@orca-board/contract";
import {
  AgentIdSchema,
  CONVERSATION_TEXT_PREVIEW_MAX_CHARS,
  ConversationSessionIdSchema,
  OutputRefIdSchema,
  TerminalIdSchema,
  type AgentProvider,
} from "@orca-board/contract";
import { extractOwnerMessagesFromConversation } from "@orca-board/leak-scan";
import { afterEach, describe, expect, it } from "vitest";
import { createAgyConversationReader } from "../agy-reader.ts";
import { createClaudeConversationReader } from "../claude-reader.ts";
import type { ProviderConversationReader } from "../conversation-types.ts";
import type { FileRangeResult, FileSliceReaderPort } from "../local-file-slice-reader.ts";
import { createSqliteStoreBundle } from "../sqlite-store-bundle.ts";
import type { StoragePort } from "../sqlite-store.ts";
import { loadOwnerMessagesFromConversationFiles } from "./owner-quote-loader.ts";

const THIS_FILE = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(THIS_FILE), "../../../../..");
const FRONT_GATE_DIRS = [
  "apps/server/src/service/front-gate",
  "apps/server/src/adapters/front-gate",
  "packages/contract/src/front-gate",
] as const;
const MOVED_TEST_NAMES = [
  "matches edited Chinese/English quotes and catches parenthetical 4-char insertion",
  "catches 20-35 unit Chinese quotes smuggled inside inline backticks or fenced code blocks",
] as const;

const LONG_OWNER_TEXT = "这是一段很长的交办人原话，用来确认挑出来的是全文而不是截断后的预览。".repeat(1200);
const CLAUDE_RECORDS: readonly unknown[] = [
  { type: "user", uuid: "u-01", timestamp: "2026-12-01T01:00:00.000Z", message: { role: "user", content: "请把看板的排序改成按最近更新时间倒序排列，别的先不动" } },
  { type: "assistant", uuid: "a-01", message: { role: "assistant", content: [{ type: "text", text: "好的，我先看一下排序代码在哪里。" }, { type: "tool_use", id: "toolu_fixture_01", name: "Bash", input: { command: "ls src" } }] } },
  { type: "user", uuid: "u-02", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_fixture_01", content: "工具输出：一共找到十二个文件，排序代码在第三个" }] } },
  { type: "user", uuid: "u-03", message: { role: "user", content: "<system-reminder>\n这是系统提醒，不是交办人打的字\n</system-reminder>\n第三栏的标题改短一点，颜色保持原样" } },
  { type: "user", uuid: "u-04", message: { role: "user", content: "<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>" } },
  { type: "user", uuid: "u-05", message: { role: "user", content: "<local-command-stdout>本地命令的输出不算交办人的话</local-command-stdout>" } },
  { type: "user", uuid: "u-06", message: { role: "user", content: [{ type: "text", text: "  先把按钮做成圆角，再给我看一眼  " }, { type: "text", text: "<system-reminder>夹在数组里的系统提醒也要去掉</system-reminder>" }] } },
  { type: "user", uuid: "u-07", isMeta: true, message: { role: "user", content: "带元信息标记的话不是交办人打的" } },
  { type: "user", uuid: "u-08", isSidechain: true, message: { role: "user", content: "旁支对话里的话不算" } },
  { type: "user", uuid: "u-09", isCompactSummary: true, message: { role: "user", content: "压缩摘要：之前聊了排序和标题" } },
  { type: "user", uuid: "u-10", message: { role: "user", content: "<system-reminder>只有提醒没有正文</system-reminder>" } },
  { type: "user", uuid: "u-11", message: { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } }] } },
  { type: "user", uuid: "u-12", message: { role: "user", content: [{ type: "text", text: "<command-name>/model</command-name>" }, { type: "text", text: "数组里本地命令包装后面跟着的正文要收" }] } },
  { type: "user", uuid: "u-13", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_fixture_02", content: [{ type: "text", text: "数组形式的工具结果也不算" }] }, { type: "text", text: "工具结果后面交办人补了一句：先别提交" }] } },
  { type: "system", subtype: "compact_boundary", content: "压缩边界的摘要不算" },
  { type: "summary", summary: "会话摘要不算" },
  { type: "user", uuid: "u-14", message: { role: "user", content: LONG_OWNER_TEXT } },
];
const CLAUDE_FILE_TEXT = `${[
  ...CLAUDE_RECORDS.slice(0, 5).map((r) => JSON.stringify(r)),
  "",
  "{这一行不是合法的 JSON",
  ...CLAUDE_RECORDS.slice(5).map((r) => JSON.stringify(r)),
].join("\n")}\n`;
const CLAUDE_EXPECTED: readonly string[] = [
  "请把看板的排序改成按最近更新时间倒序排列，别的先不动",
  "第三栏的标题改短一点，颜色保持原样",
  "先把按钮做成圆角，再给我看一眼",
  "数组里本地命令包装后面跟着的正文要收",
  "工具结果后面交办人补了一句：先别提交",
  LONG_OWNER_TEXT,
];
const AGY_STEPS: readonly unknown[] = [
  { step_index: 0, type: "USER_INPUT", source: "USER_EXPLICIT", created_at: "2026-12-01T02:00:00Z", content: "<USER_REQUEST>\n帮我把登录页的报错提示改成中文\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n当前时间和打开的文件\n</ADDITIONAL_METADATA>" },
  { step_index: 1, type: "PLANNER_RESPONSE", thinking: "先找报错提示在哪", content: "我来改登录页的报错提示。", tool_calls: [{ id: "tc-fixture-1", name: "view_file", args: { RelativePath: "src/login.ts" } }] },
  { step_index: 2, type: "GENERIC", status: "DONE", content: "工具输出：登录页一共有三处报错提示" },
  { step_index: 3, type: "USER_INPUT", content: "<EPHEMERAL_MESSAGE>临时系统消息不算交办人的话</EPHEMERAL_MESSAGE>\n顺便把按钮文字也改成中文" },
  { step_index: 4, type: "SYSTEM_MESSAGE", content: "系统消息不算" },
  { step_index: 5, type: "USER_INPUT", content: "<ADDITIONAL_METADATA>只有包装没有正文</ADDITIONAL_METADATA>" },
  { step_index: 6, type: "USER_INPUT", content: "  没有包装的话也照收  " },
  { step_index: 7, type: "CHECKPOINT", content: "检查点摘要不算" },
  { step_index: 8, type: "ERROR_MESSAGE", content: "出错信息不算" },
  { step_index: 9, type: "USER_INPUT", content: "<USER_SETTINGS_CHANGE>设置改动不算</USER_SETTINGS_CHANGE><SYSTEM_MESSAGE>系统包装不算</SYSTEM_MESSAGE>改完记得跑一遍测试" },
];
const AGY_FILE_TEXT = `${AGY_STEPS.map((s) => JSON.stringify(s)).join("\n")}\n`;
const AGY_EXPECTED: readonly string[] = [
  "帮我把登录页的报错提示改成中文",
  "顺便把按钮文字也改成中文",
  "没有包装的话也照收",
  "改完记得跑一遍测试",
];

const FORMATS = [
  ["claude_code", CLAUDE_FILE_TEXT, CLAUDE_EXPECTED],
  ["agy", AGY_FILE_TEXT, AGY_EXPECTED],
] as const;

const stores: StoragePort[] = [];
afterEach(() => {
  while (stores.length > 0) stores.pop()?.close();
});

function rangeOf(bytes: Buffer | undefined, offsetBytes: number, maxBytes: number): FileRangeResult {
  const all = bytes ?? Buffer.alloc(0);
  const start = Math.min(offsetBytes, all.length);
  return {
    exists: bytes !== undefined, inode: "1", sizeBytes: all.length, offsetBytes: start,
    bytes: Buffer.from(all.subarray(start, start + maxBytes)),
  };
}

function inMemoryFiles(files: ReadonlyMap<string, string>): FileSliceReaderPort {
  const bytesOf = (path: string): Buffer | undefined => {
    const text = files.get(path);
    return text === undefined ? undefined : Buffer.from(text, "utf8");
  };
  return {
    statFile: (path) => {
      const bytes = bytesOf(path);
      return Promise.resolve({ exists: bytes !== undefined, inode: "1", sizeBytes: bytes?.length ?? 0, mtimeMs: 0 });
    },
    readRange: (path, offsetBytes, maxBytes) => Promise.resolve(rangeOf(bytesOf(path), offsetBytes, maxBytes)),
    readTail: (path, maxBytes) => {
      const bytes = bytesOf(path);
      return Promise.resolve(rangeOf(bytes, Math.max(0, (bytes?.length ?? 0) - maxBytes), maxBytes));
    },
  };
}

async function loadViaFrontGate(provider: AgentProvider, fileText: string): Promise<readonly string[]> {
  const bundle = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "" });
  stores.push(bundle.store);
  const agentId = AgentIdSchema.parse("m1:t1");
  const filePath = `/virtual/${provider}-session.jsonl`;
  bundle.store.upsertAgentRecord({
    agentId, terminalId: TerminalIdSchema.parse("m1:t1"), machineCode: "m1", provider, updatedAt: "2026-12-01T00:00:00.000Z",
  });
  bundle.store.upsertConversationSession({
    agentId, sessionId: ConversationSessionIdSchema.parse("sess-fixture-1"), provider, filePath, fullFilePath: null,
    nowIso: "2026-12-01T00:00:00.000Z", markCurrent: true,
  });
  return loadOwnerMessagesFromConversationFiles({
    store: bundle.store, localFileReader: inMemoryFiles(new Map([[filePath, fileText]])),
  });
}

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(full));
    else if (/\.tsx?$/u.test(entry.name)) out.push(full);
  }
  return out;
}

function frontGateNonTestSources(): ReadonlyArray<readonly [string, string]> {
  return FRONT_GATE_DIRS.flatMap((dir) => listSourceFiles(join(REPO_ROOT, dir)))
    .filter((file) => !/(?:\.test|-helper|-fixture)\.tsx?$/u.test(file))
    .map((file) => [file.slice(REPO_ROOT.length + 1), readFileSync(file, "utf8")] as const);
}

function filesMatching(patterns: readonly RegExp[]): readonly string[] {
  return frontGateNonTestSources().flatMap(([path, text]) =>
    patterns.filter((re) => re.test(text)).map((re) => `${path} ~ ${re.source}`));
}

describe("criterion 2: leak-scan function picks the same owner messages as the front-gate loader", () => {
  it.each(FORMATS)("criterion 2: %s — same fixture file, same messages as loadOwnerMessagesFromConversationFiles", async (format, fileText, expected) => {
    const fromLoader = await loadViaFrontGate(format, fileText);
    expect(extractOwnerMessagesFromConversation(format, fileText)).toEqual(fromLoader);
    expect(fromLoader).toEqual(expected);
  });
});

describe("criterion 3: front-gate dirs keep only calls, no matcher or conversation-parsing implementation", () => {
  it("criterion 3: apps/server/src/service/front-gate/owner-quote-matcher.ts no longer exists", () => {
    expect(existsSync(join(REPO_ROOT, "apps/server/src/service/front-gate/owner-quote-matcher.ts"))).toBe(false);
  });

  it("criterion 3: no quote tokenizing or matching implementation under the front-gate dirs", () => {
    expect(filesMatching([
      /p\{Script=Han\}/u,
      /shingle/iu,
      /\b(?:function|const|let)\s+(?:tokenizeMixedUnits|stripCodeForProse|createOwnerQuoteMatcher)\b/u,
      /\bclass\s+\w*OwnerQuoteMatcher/u,
    ])).toEqual([]);
  });

  it("criterion 3: no line-by-line conversation parsing or owner-message picking under the front-gate dirs", () => {
    expect(filesMatching([
      /\.parseLine\s*\(/u,
      /\brawOwnerText\b/u,
      /\bcreate(?:Claude|Agy)ConversationReader\b/u,
      /system-reminder|local-command|command-name|USER_REQUEST|ADDITIONAL_METADATA|EPHEMERAL_MESSAGE/u,
    ])).toEqual([]);
  });

  it("criterion 3: the front-gate loader calls extractOwnerMessagesFromConversation from @orca-board/leak-scan", () => {
    const loader = readFileSync(join(REPO_ROOT, "apps/server/src/adapters/front-gate/owner-quote-loader.ts"), "utf8");
    expect(loader).toMatch(/import\s*\{[^}]*\bextractOwnerMessagesFromConversation\b[^}]*\}\s*from\s*"@orca-board\/leak-scan"/u);
    expect(loader).toMatch(/\bextractOwnerMessagesFromConversation\s*\(/u);
  });

  it("criterion 3: packages/contract no longer defines or exports DEFAULT_OWNER_QUOTE_*", () => {
    const definitions = listSourceFiles(join(REPO_ROOT, "packages/contract/src"))
      .filter((file) => /DEFAULT_OWNER_QUOTE_/u.test(readFileSync(file, "utf8")));
    expect(definitions).toEqual([]);
    expect(Object.keys(contract).filter((name) => name.startsWith("DEFAULT_OWNER_QUOTE_"))).toEqual([]);
  });

  it("criterion 1/3: the owner-quote-matcher test group no longer lives under apps/server", () => {
    const leftovers = listSourceFiles(join(REPO_ROOT, "apps/server/src"))
      .filter((file) => file.endsWith(".test.ts") && file !== THIS_FILE)
      .filter((file) => MOVED_TEST_NAMES.some((name) => readFileSync(file, "utf8").includes(name)));
    expect(leftovers).toEqual([]);
  });
});

function ownerBlocksShownInConversationView(reader: ProviderConversationReader, fileText: string): ReadonlyArray<readonly [string, boolean, number]> {
  const shown: Array<readonly [string, boolean, number]> = [];
  let byteOffset = 0;
  let refSeq = 0;
  for (const line of fileText.split("\n")) {
    const effects = reader.parseLine(line, {
      sessionId: ConversationSessionIdSchema.parse("sess-fixture-1"), byteOffset, filePath: "/virtual/session.jsonl", fullFilePath: null,
      registerOutput: () => OutputRefIdSchema.parse(`out:${String((refSeq += 1)).padStart(8, "0")}`),
    });
    for (const eff of effects) {
      if (eff.kind === "append" && eff.block.kind === "owner_message") shown.push([eff.block.text, eff.block.truncated, eff.block.imageCount]);
    }
    byteOffset += Buffer.byteLength(line, "utf8") + 1;
  }
  return shown;
}

describe("criterion 5: front gate and conversation view behave as before (main already green, guards against regression)", () => {
  it.each(FORMATS)("criterion 5: front-gate loader still reloads the same owner messages from a %s file", async (format, fileText, expected) => {
    expect(await loadViaFrontGate(format, fileText)).toEqual(expected);
  });

  it("criterion 5: the conversation view still shows the same owner_message blocks for both formats", () => {
    expect(ownerBlocksShownInConversationView(createClaudeConversationReader(), CLAUDE_FILE_TEXT)).toEqual([
      ["请把看板的排序改成按最近更新时间倒序排列，别的先不动", false, 0],
      ["第三栏的标题改短一点，颜色保持原样", false, 0],
      ["先把按钮做成圆角，再给我看一眼", false, 0],
      ["", false, 1],
      ["数组里本地命令包装后面跟着的正文要收", false, 0],
      ["工具结果后面交办人补了一句：先别提交", false, 0],
      [LONG_OWNER_TEXT.slice(0, CONVERSATION_TEXT_PREVIEW_MAX_CHARS), true, 0],
    ]);
    expect(ownerBlocksShownInConversationView(createAgyConversationReader(), AGY_FILE_TEXT)).toEqual([
      ["帮我把登录页的报错提示改成中文", false, 0],
      ["顺便把按钮文字也改成中文", false, 0],
      ["", false, 0],
      ["没有包装的话也照收", false, 0],
      ["改完记得跑一遍测试", false, 0],
    ]);
  });
});
