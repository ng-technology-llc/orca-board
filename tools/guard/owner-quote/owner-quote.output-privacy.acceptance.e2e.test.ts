// #320 验收预写（307-3）：第 6 条「update、check 的标准输出、标准错误里不出现夹具里交办人的话（整句或任意连续 6 个字）
// 和对话根目录、缓存目录的路径」。
// 三种情况都看两路输出：正常（update 冷建、热建；check 查到；check 查不到）和出错（不认识的子命令；缓存目录建不起来）。
// 原话按原样和 \uXXXX 全转义（大小写两种）搜；含汉字的原话切任意连续 6 个字，纯英文的原话切任意连续 6 个词
// （跟比对的切词一样，1 个英文词算 1 个；按 6 个字母切会误伤报错信息里常见的 "in the"、"requir" 之类片段）。
// 路径去掉开头的「/」再搜，相对路径写法（../../tmp/…）也算漏。
// 正常的几种都要求标准输出正好一行合法 JSON（证明命令真跑了，不是没找到入口就退出）。
// 出错的两种：不认识的子命令按小单「出错 2」要求退出码 2；缓存目录的上一级是个普通文件、缓存建不起来时，
// check 要么按出错退 2，要么照常判出一行合法结果（小单没规定这种情况算不算出错），update 只要求进程正常结束。
// 夹具摆法、子进程环境见 owner-quote-test-fixture.ts。
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  NEGATIVES,
  POSITIVES,
  createWorkspace,
  ownerMessagesOf,
  parseCheckLine,
  quoteWindows,
  removeWorkspace,
  rootAndCacheArgs,
  runRaw,
  unicodeEscape,
  type CliRun,
  type Workspace,
} from "./owner-quote-test-fixture.ts";

let ws: Workspace | undefined;

beforeEach(() => {
  ws = createWorkspace();
});

afterEach(() => {
  removeWorkspace(ws);
  ws = undefined;
});

function workspace(): Workspace {
  if (ws === undefined) throw new Error("夹具没建好");
  return ws;
}

const HAN_RE = /\p{Script=Han}/u;
const WORD_RE = /[A-Za-z0-9]+/gu;

/** 一句原话本身，加上含汉字时任意连续 6 个字、纯英文时任意连续 6 个词（取原文里那一段）。 */
function outputWindows(message: string): string[] {
  if (HAN_RE.test(message)) return quoteWindows(message);
  const words = [...message.matchAll(WORD_RE)];
  const out = new Set<string>([message]);
  for (let i = 0; i + 6 <= words.length; i += 1) {
    const first = words[i];
    const last = words[i + 5];
    if (first !== undefined && last !== undefined) out.add(message.slice(first.index, last.index + last[0].length));
  }
  return [...out];
}

/** check 按出错退 2，或照常判完（退出码 0/1 且输出一行合法结果）；没找到入口、崩掉都不算。 */
function checkHandled(run: CliRun): boolean {
  if (run.exitCode === 2) return true;
  if (run.exitCode !== 0 && run.exitCode !== 1) return false;
  try {
    return parseCheckLine(run).matched === (run.exitCode === 1);
  } catch (err: unknown) {
    if (err instanceof Error) return false;
    throw err;
  }
}

function stripLeadingSlash(path: string): string {
  return path.replace(/^\/+/u, "");
}

/** 两路输出里漏出来的东西；没漏返回空数组。 */
function leaksIn(w: Workspace, run: CliRun, cacheDir: string = w.cacheDir): string[] {
  const needles = [
    ...ownerMessagesOf(w).flatMap(outputWindows).flatMap((q) => [
      { what: `原话 ${JSON.stringify(q)}`, text: q },
      { what: `原话 ${JSON.stringify(q)}（\\uxxxx）`, text: unicodeEscape(q, false) },
      { what: `原话 ${JSON.stringify(q)}（\\uXXXX）`, text: unicodeEscape(q, true) },
    ]),
    { what: "Claude Code 对话根目录", text: stripLeadingSlash(w.claudeRoot) },
    { what: "agy 对话根目录", text: stripLeadingSlash(w.agyRoot) },
    { what: "缓存目录", text: stripLeadingSlash(cacheDir) },
  ];
  const streams = [
    { name: "stdout", text: run.stdout },
    { name: "stderr", text: run.stderr },
  ];
  return streams.flatMap((s) => needles.filter((n) => s.text.includes(n.text)).map((n) => `${s.name}：${n.what}`));
}

it("criterion 6: update 冷建、热建时，标准输出和标准错误里都没有交办人原话和对话根目录、缓存目录的路径", async () => {
  const w = workspace();
  const cold = await runRaw(w, ["update", ...rootAndCacheArgs(w)], "");
  const warm = await runRaw(w, ["update", ...rootAndCacheArgs(w)], "");
  expect([cold.exitCode, warm.exitCode]).toEqual([0, 0]);
  expect([cold.stdout, warm.stdout].map((out) => out.trim().split("\n").length)).toEqual([1, 1]);
  expect(cold.stdout).toContain("bytesRead");
  expect([...leaksIn(w, cold), ...leaksIn(w, warm)]).toEqual([]);
});

it.each(POSITIVES)("criterion 6: check 查到时（退出码 1），两路输出里没有原话和路径：$label", async (sample) => {
  const w = workspace();
  const run = await runRaw(w, ["check", ...rootAndCacheArgs(w)], sample.text);
  expect({ exitCode: run.exitCode, matched: parseCheckLine(run).matched }).toEqual({ exitCode: 1, matched: true });
  expect(leaksIn(w, run)).toEqual([]);
});

it.each(NEGATIVES)("criterion 6: check 查不到时（退出码 0），两路输出里没有原话和路径：$label", async (sample) => {
  const w = workspace();
  const run = await runRaw(w, ["check", ...rootAndCacheArgs(w)], sample.text);
  expect({ exitCode: run.exitCode, matched: parseCheckLine(run).matched }).toEqual({ exitCode: 0, matched: false });
  expect(leaksIn(w, run)).toEqual([]);
});

it("criterion 6: 出错时（不认识的子命令，参数里带着根目录和缓存目录），退出码 2，两路输出里没有原话和路径", async () => {
  const w = workspace();
  const [positive] = POSITIVES;
  const run = await runRaw(w, ["inspect", ...rootAndCacheArgs(w)], positive?.text ?? "");
  expect(run.exitCode).toBe(2);
  expect(leaksIn(w, run)).toEqual([]);
});

it("criterion 6: 出错时（缓存目录的上一级是个普通文件，缓存建不起来），update、check 两路输出里都没有原话和路径", async () => {
  const w = workspace();
  const blocker = join(w.dir, "blocker");
  writeFileSync(blocker, "not a directory\n");
  const cacheDir = join(blocker, "cache");
  const [positive] = POSITIVES;
  const update = await runRaw(w, ["update", ...rootAndCacheArgs(w, cacheDir)], "");
  const check = await runRaw(w, ["check", ...rootAndCacheArgs(w, cacheDir)], positive?.text ?? "");
  expect(update.exitCode).not.toBeNull();
  expect(checkHandled(check)).toBe(true);
  expect([...leaksIn(w, update, cacheDir), ...leaksIn(w, check, cacheDir)]).toEqual([]);
});
