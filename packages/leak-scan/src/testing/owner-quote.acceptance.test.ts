// #318 验收预写（307-1）：原话比对和「从对话文件挑交办人的话」挪进 @orca-board/leak-scan。
// 工人要照着提供（都从包入口 src/index.ts 导出）：
//   - createOwnerQuoteMatcher、stripCodeForProse、tokenizeMixedUnits：名字、参数、返回跟挪之前一样；
//   - 四个阈值常量，名字不变：DEFAULT_OWNER_QUOTE_PROSE_THRESHOLD_UNITS（20）、
//     DEFAULT_OWNER_QUOTE_UNSTRIPPED_THRESHOLD_UNITS（36）、DEFAULT_OWNER_QUOTE_SHINGLE_K（6）、
//     DEFAULT_OWNER_QUOTE_MAX_GAP_TOKENS（3）；
//   - extractOwnerMessagesFromConversation(format: "claude_code" | "agy", content: string): readonly string[]
//     content 是一份对话文件的全文；返回其中交办人打的话，按文件里的先后，每条去掉首尾空白，空的不收
//     （跟现在 loadOwnerMessagesFromConversationFiles 读同一份文件挑出的一样）；
//   - 原来 leak-scanner.test.ts 里 owner-quote-matcher 那组测试挪到 packages/leak-scan 下，两条测试名保持原样。
// 期望值是用挪之前的代码（main c7deb65）对同样的输入跑出来的。夹具里的原话全是自造的。
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJson } from "@orca-board/contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  DEFAULT_OWNER_QUOTE_MAX_GAP_TOKENS,
  DEFAULT_OWNER_QUOTE_PROSE_THRESHOLD_UNITS,
  DEFAULT_OWNER_QUOTE_SHINGLE_K,
  DEFAULT_OWNER_QUOTE_UNSTRIPPED_THRESHOLD_UNITS,
  createOwnerQuoteMatcher,
  extractOwnerMessagesFromConversation,
  stripCodeForProse,
  tokenizeMixedUnits,
} from "../index.ts";

const THIS_FILE = fileURLToPath(import.meta.url);
const PACKAGE_ROOT = resolve(dirname(THIS_FILE), "../..");
const REPO_ROOT = resolve(PACKAGE_ROOT, "../..");

const Q_ZH = "所有往外发的代码和留言都必须先过前台的五类检查，绝不许跳过任何一关直接发出去";
const Q_EN = "Every outbound code push and pull request comment must pass the five category front gate check before leaving";
const Q32 = "这条交办人原话一共三十二个汉字哪怕塞进反引号或者代码围栏里也一样要拦";
const CODE_BODY = [
  "const boardRefreshIntervalSeconds = 45;",
  "export function refreshBoardNow(trigger: string) {",
  "  const queue = createRefreshQueue(boardRefreshIntervalSeconds, trigger);",
  "  return scheduleRefresh(queue, 'manual', true);",
  "}",
].join("\n");
const Q_CODE = `把下面这段配置原样贴进去：\n\`\`\`ts\n${CODE_BODY}\n\`\`\``;
const EDITED_ZH = "> 所有往外发的代码和留言都必须先经过前台的五类检查，绝不允许跳过任何一关直接发出去";
const EDITED_EN = "Every outbound code push and every pull request comment must pass the five category gate check before leaving";

type Hit = readonly [matched: boolean, mode: "prose" | "unstripped" | null, prose: number, unstripped: number];

// [用例名, 输入, 挪之前的 matched, mode, proseScoreUnits, unstrippedScoreUnits]
const DEFAULT_MATCHER_ROWS: ReadonlyArray<readonly [string, string, ...Hit]> = [
  ["edited Chinese quote", EDITED_ZH, true, "prose", 37, 37],
  ["exact English quote", Q_EN, true, "prose", 36, 36],
  ["parenthetical insertion", "所有往外发的代码和留言都必须先过前台（补充说明）的五类检查，绝不许跳过任何一关直接发出去", true, "prose", 37, 37],
  ["paraphrased summary", "结论：出站前统一做五类检查，不通过则拦截。", false, null, 0, 0],
  ["quote inside inline backticks", `说明：\`${Q32}\``, true, "prose", 34, 34],
  ["quote inside txt fence", `\`\`\`txt\n${Q32}\n\`\`\``, true, "prose", 34, 34],
  ["quote as comment inside ts fence", `\`\`\`ts\n// ${Q32}\n\`\`\``, true, "prose", 34, 34],
  ["owner code inside ts fence", `\`\`\`ts\n${CODE_BODY}\n\`\`\``, true, "unstripped", 0, 38],
  ["owner code without fence", CODE_BODY, true, "unstripped", 0, 36],
  ["first 12 chars only", Q_ZH.slice(0, 12), false, null, 12, 12],
  ["edited English quote", EDITED_EN, false, null, 16, 16],
  ["mixed Chinese and English fragments", "Note: 所有往外发的代码和留言 must pass 前台的五类检查", false, null, 11, 11],
  ["unrelated text", "今天天气不错，我们去公园散步吧", false, null, 0, 0],
  ["markdown-quoted exact quote", `> ${Q_ZH}`, true, "prose", 37, 37],
];

const DEFAULT_MATCHER_CASES = DEFAULT_MATCHER_ROWS.map(([label, input, ...hit]) => ({ label, input, hit }));

type InspectResult = ReturnType<ReturnType<typeof createOwnerQuoteMatcher>["inspect"]>;

function hitOf(result: InspectResult): Hit {
  return [result.matched, result.mode, result.proseScoreUnits, result.unstrippedScoreUnits];
}

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

describe("criterion 1: @orca-board/leak-scan exports the owner-quote matcher unchanged", () => {
  it("criterion 1: exports the four threshold constants with unchanged values (prose 20, unstripped 36, 6-gram, gap <= 3)", () => {
    expect(DEFAULT_OWNER_QUOTE_PROSE_THRESHOLD_UNITS).toBe(20);
    expect(DEFAULT_OWNER_QUOTE_UNSTRIPPED_THRESHOLD_UNITS).toBe(36);
    expect(DEFAULT_OWNER_QUOTE_SHINGLE_K).toBe(6);
    expect(DEFAULT_OWNER_QUOTE_MAX_GAP_TOKENS).toBe(3);
    const matcher = createOwnerQuoteMatcher();
    expect([matcher.proseThresholdUnits, matcher.unstrippedThresholdUnits]).toEqual([20, 36]);
  });

  it.each(DEFAULT_MATCHER_CASES)("criterion 1: same input, same score and hit as before the move: $label", ({ input, hit }) => {
    const matcher = createOwnerQuoteMatcher();
    for (const quote of [Q_ZH, Q_EN, Q32, Q_CODE]) matcher.addOwnerMessage(quote);
    expect(matcher.getMessageCount()).toBe(4);
    expect(hitOf(matcher.inspect(input))).toEqual(hit);
  });

  it("criterion 1: options, corpus cap and replaceOwnerMessages score the same as before the move", () => {
    const k3 = createOwnerQuoteMatcher({ shingleK: 3 });
    k3.addOwnerMessage(Q_EN);
    expect(hitOf(k3.inspect(EDITED_EN))).toEqual([true, "prose", 34, 34]);
    const low = createOwnerQuoteMatcher({ proseThresholdUnits: 16 });
    low.addOwnerMessage(Q_EN);
    expect(hitOf(low.inspect(EDITED_EN))).toEqual([true, "prose", 16, 16]);
    const strict = createOwnerQuoteMatcher({ proseThresholdUnits: 40, unstrippedThresholdUnits: 80, shingleK: 4, maxGapTokens: 0 });
    strict.addOwnerMessage(Q_ZH);
    expect([strict.proseThresholdUnits, strict.unstrippedThresholdUnits]).toEqual([40, 80]);
    expect(hitOf(strict.inspect(EDITED_ZH))).toEqual([false, null, 37, 37]);

    const capped = createOwnerQuoteMatcher({ maxCorpusMessages: 2 });
    for (const quote of [Q_ZH, Q_EN, Q32]) capped.addOwnerMessage(quote);
    expect(capped.getMessageCount()).toBe(2);
    expect(hitOf(capped.inspect(Q_ZH))).toEqual([false, null, 0, 0]);
    expect(hitOf(capped.inspect(Q32))).toEqual([true, "prose", 34, 34]);
    capped.replaceOwnerMessages(["  ", Q_ZH, "", Q_EN]);
    expect(capped.getMessageCount()).toBe(2);
    expect(hitOf(capped.inspect(Q_ZH))).toEqual([true, "prose", 37, 37]);
    expect(hitOf(capped.inspect(Q32))).toEqual([false, null, 0, 0]);
  });

  it("criterion 1: stripCodeForProse and tokenizeMixedUnits give the same output as before the move", () => {
    expect(tokenizeMixedUnits("汉字abc DEF-12 ok")).toEqual([
      { norm: "汉", weight: 1 }, { norm: "字", weight: 1 }, { norm: "abc", weight: 2 },
      { norm: "def", weight: 2 }, { norm: "12", weight: 2 }, { norm: "ok", weight: 2 },
    ]);
    expect(stripCodeForProse("```ts\nconst x = 1;\n```")).toBe("\n");
    expect(stripCodeForProse("前言 `inline code` 后记")).toBe("前言   后记");
    expect(stripCodeForProse("前言 `这里是六个汉字以上的话` 后记")).toBe("前言  这里是六个汉字以上的话  后记");
    expect(stripCodeForProse("> 引用一行\n>> 再引用")).toBe("引用一行\n再引用");
    expect(stripCodeForProse("```txt\nplain words that look like prose here ok\n```")).toBe("\nplain words that look like prose here ok\n");
    expect(stripCodeForProse(`\`\`\`\n${Q32}\n\`\`\``)).toBe(`\n${Q32}\n`);
  });

  it("criterion 1: the owner-quote-matcher test group now lives under packages/leak-scan with its test names kept", () => {
    const testSources = listFiles(join(PACKAGE_ROOT, "src"))
      .filter((file) => file.endsWith(".test.ts") && file !== THIS_FILE)
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");
    expect(testSources).toContain("matches edited Chinese/English quotes and catches parenthetical 4-char insertion");
    expect(testSources).toContain("catches 20-35 unit Chinese quotes smuggled inside inline backticks or fenced code blocks");
  });
});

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

describe("criterion 2: @orca-board/leak-scan picks the owner's messages from one conversation file's text", () => {
  it("criterion 2: Claude Code — keeps plain messages, strips system reminders, drops local-command wrappers, tool results, meta, sidechain and summaries", () => {
    expect(extractOwnerMessagesFromConversation("claude_code", CLAUDE_FILE_TEXT)).toEqual(CLAUDE_EXPECTED);
  });

  it("criterion 2: agy — strips the user wrappers and keeps only USER_INPUT text", () => {
    expect(extractOwnerMessagesFromConversation("agy", AGY_FILE_TEXT)).toEqual(AGY_EXPECTED);
  });

  it("criterion 2: an empty file yields no messages in either format", () => {
    expect(extractOwnerMessagesFromConversation("claude_code", "")).toEqual([]);
    expect(extractOwnerMessagesFromConversation("agy", "")).toEqual([]);
  });
});

const IMPORT_SPECIFIER_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"']+)["']/gu;
const APP_PACKAGE_RE = /^@orca-board\/(?:server|board|cli)(?:\/|$)/u;
const PackageJsonSchema = z.object({
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
});

describe("criterion 4: packages/leak-scan does not reference code under apps/", () => {
  it("criterion 4: no source file in packages/leak-scan imports from apps/ (relative path or app package name)", () => {
    const offenders: string[] = [];
    for (const file of listFiles(PACKAGE_ROOT).filter((f) => /\.(?:ts|tsx|js|mjs|cjs)$/u.test(f))) {
      for (const match of readFileSync(file, "utf8").matchAll(IMPORT_SPECIFIER_RE)) {
        const spec = match[1] ?? "";
        const target = spec.startsWith(".") ? relative(REPO_ROOT, resolve(dirname(file), spec)) : spec;
        if (APP_PACKAGE_RE.test(spec) || target.startsWith("apps/")) offenders.push(`${relative(REPO_ROOT, file)} -> ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("criterion 4: packages/leak-scan/package.json depends on no app package", () => {
    const pkg = parseJson(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8"), PackageJsonSchema);
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies });
    expect(deps.filter((name) => APP_PACKAGE_RE.test(name))).toEqual([]);
  });
});
