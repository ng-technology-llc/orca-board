// #320 验收预写（307-3）：第 2 条「缓存里没有原话」。
// 用两份夹具对话 update 建库（再 check 一次，check 也会先增量更新），然后把缓存目录里每个文件按字节搜：
// 夹具里每句交办人的话，以及其中任意连续 6 个字，都不许出现。搜的写法：
//   - UTF-8 原样；JSON 转义（JSON.stringify，及 \uXXXX 大小写两种全转义）；UTF-16LE、UTF-16BE；百分号编码（大小写两种）；
//   - 6 个字里含汉字时，再搜「字和字之间夹了 ≤8 字节别的东西」的写法（例如把切好的词用分隔符串起来存），
//     UTF-8 和 \uXXXX 两种都搜——按词存明文不算「只存哈希」。
// 夹具摆法、子进程环境见 owner-quote-test-fixture.ts。
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  POSITIVES,
  createWorkspace,
  listCacheFiles,
  ownerMessagesOf,
  removeWorkspace,
  runCheck,
  runUpdate,
  type Workspace,
} from "./owner-quote-test-fixture.ts";

const WINDOW_CHARS = 6;
const MAX_GAP_BYTES = 8;
const HAN_RE = /\p{Script=Han}/u;

let ws: Workspace | undefined;

afterEach(() => {
  removeWorkspace(ws);
  ws = undefined;
});

interface Needle {
  readonly text: string;
  readonly encoding: string;
  readonly bytes: Buffer;
}

function hex4(ch: string, upper: boolean): string {
  const units: string[] = [];
  for (let i = 0; i < ch.length; i += 1) {
    const h = (ch.charCodeAt(i)).toString(16).padStart(4, "0");
    units.push(`\\u${upper ? h.toUpperCase() : h}`);
  }
  return units.join("");
}

function utf16be(text: string): Buffer {
  const le = Buffer.from(text, "utf16le");
  const be = Buffer.alloc(le.length);
  for (let i = 0; i + 1 < le.length; i += 2) {
    be[i] = le[i + 1] ?? 0;
    be[i + 1] = le[i] ?? 0;
  }
  return be;
}

function encodingsOf(text: string): Needle[] {
  const chars = Array.from(text);
  const pct = encodeURIComponent(text);
  return [
    { text, encoding: "UTF-8", bytes: Buffer.from(text, "utf8") },
    { text, encoding: "JSON.stringify", bytes: Buffer.from(JSON.stringify(text).slice(1, -1), "utf8") },
    { text, encoding: "\\uxxxx", bytes: Buffer.from(chars.map((c) => hex4(c, false)).join(""), "utf8") },
    { text, encoding: "\\uXXXX", bytes: Buffer.from(chars.map((c) => hex4(c, true)).join(""), "utf8") },
    { text, encoding: "UTF-16LE", bytes: Buffer.from(text, "utf16le") },
    { text, encoding: "UTF-16BE", bytes: utf16be(text) },
    { text, encoding: "percent", bytes: Buffer.from(pct, "utf8") },
    { text, encoding: "percent-lower", bytes: Buffer.from(pct.replace(/%[0-9A-F]{2}/gu, (m) => m.toLowerCase()), "utf8") },
  ];
}

function windowsOf(message: string): string[] {
  const chars = Array.from(message);
  const out = new Set<string>([message]);
  for (let i = 0; i + WINDOW_CHARS <= chars.length; i += 1) out.add(chars.slice(i, i + WINDOW_CHARS).join(""));
  return [...out];
}

function escapeLatin1(bytes: Buffer): string {
  return bytes.toString("latin1").replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** 含汉字的 6 字窗口：字和字之间允许夹 ≤8 字节任意内容（UTF-8、\uXXXX 两种），按 latin1 逐字节匹配。 */
function gappedPatternsOf(window: string): { encoding: string; re: RegExp }[] {
  if (!HAN_RE.test(window)) return [];
  const chars = Array.from(window).filter((c) => c.trim().length > 0);
  const gap = `[\\s\\S]{0,${String(MAX_GAP_BYTES)}}`;
  const utf8 = chars.map((c) => escapeLatin1(Buffer.from(c, "utf8"))).join(gap);
  const escaped = chars.map((c) => escapeLatin1(Buffer.from(hex4(c, false), "utf8"))).join(gap);
  return [
    { encoding: "UTF-8 夹分隔符", re: new RegExp(utf8, "u") },
    { encoding: "\\uXXXX 夹分隔符", re: new RegExp(escaped, "iu") },
  ];
}

function findLeaks(files: readonly { rel: string; bytes: Buffer }[], messages: readonly string[]): string[] {
  const leaks: string[] = [];
  for (const window of messages.flatMap(windowsOf)) {
    const needles = encodingsOf(window);
    const patterns = gappedPatternsOf(window);
    for (const file of files) {
      const latin1 = file.bytes.toString("latin1");
      const hits = [
        ...needles.filter((n) => file.bytes.includes(n.bytes)).map((n) => n.encoding),
        ...patterns.filter((p) => p.re.test(latin1)).map((p) => p.encoding),
      ];
      leaks.push(...hits.map((encoding) => `${file.rel}：${JSON.stringify(window)}（${encoding}）`));
    }
  }
  return leaks;
}

it("criterion 2: 建库后缓存目录任何文件里都搜不到交办人原话，也搜不到其中任意连续 6 个字（UTF-8、JSON 转义等常见编码）", async () => {
  ws = createWorkspace();
  const built = await runUpdate(ws);
  expect(built.files).toBe(2);
  const [positive] = POSITIVES;
  expect((await runCheck(ws, positive?.text ?? "")).exitCode).toBe(1);

  const cacheFiles = listCacheFiles(ws.cacheDir);
  const files = cacheFiles.map((path) => ({ rel: relative(ws?.cacheDir ?? "", path), bytes: readFileSync(path) }));
  expect(files.reduce((sum, f) => sum + f.bytes.length, 0)).toBeGreaterThan(0);

  const messages = ownerMessagesOf(ws);
  expect(messages).toHaveLength(5);
  expect(findLeaks(files, messages)).toEqual([]);
});

it("criterion 2: 搜法自检——把原话按 UTF-8、JSON 全转义、用分隔符串起的切词三种写法放进文件，都能搜出来", () => {
  const message = "看板上每张卡片都要标出最后一次改动的时间";
  const tokensJoined = Array.from(message).join("\u001f");
  const samples = [
    { rel: "plain", bytes: Buffer.from(`{"m":"${message}"}`, "utf8") },
    { rel: "ascii-json", bytes: Buffer.from(Array.from(message).map((c) => hex4(c, false)).join(""), "utf8") },
    { rel: "shingle-keys", bytes: Buffer.from(JSON.stringify({ [tokensJoined]: [0] }), "utf8") },
    { rel: "hash-only", bytes: Buffer.from("9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", "utf8") },
  ];
  const leakedFiles = new Set(findLeaks(samples, [message]).map((line) => line.slice(0, line.indexOf("："))));
  expect([...leakedFiles].sort()).toEqual(["ascii-json", "plain", "shingle-keys"]);
});
