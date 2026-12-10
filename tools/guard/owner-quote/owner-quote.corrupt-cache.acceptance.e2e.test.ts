// #320 验收预写（307-3）：第 4 条「缓存目录坏了（文件被删一半、内容乱写）时不崩：重建后照常判，判的结果跟新建一样」。
// 先用一个全新的缓存目录判几段文字，记下 {退出码, matched, mode, scoreUnits} 当「新建」的答案；
// 再在另一个缓存目录 update 建库、按下面几种办法弄坏，然后：
//   - 先 update（退出码 0、输出一行合法 JSON、files 仍为 2）再 check，结果跟新建一样；
//   - 不经 update 直接 check（每段文字各用一个刚弄坏的缓存），结果也跟新建一样，退出码不许是 2。
// 夹具摆法、子进程环境见 owner-quote-test-fixture.ts。
import { rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  NEGATIVES,
  POSITIVES,
  createWorkspace,
  listCacheFiles,
  removeWorkspace,
  runCheck,
  runUpdate,
  type Sample,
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

function pick(list: readonly Sample[], label: string): Sample {
  const found = list.find((s) => s.label.startsWith(label));
  if (found === undefined) throw new Error(`夹具里没有「${label}」这条`);
  return found;
}

// 一条走 prose 的中文正例、一条走 unstripped 的英文正例、一条中文负例。
const JUDGED: readonly Sample[] = [
  pick(POSITIVES, "zh：Claude Code 原话整句"),
  pick(POSITIVES, "en: agy owner sentence wrapped in inline code"),
  pick(NEGATIVES, "zh：只引用 Claude Code 里 AI 的回话"),
];

function garbage(length: number, seed: number): Buffer {
  const out = Buffer.alloc(Math.max(length, 64));
  let x = (seed * 2654435761 + 12345) >>> 0;
  for (let i = 0; i < out.length; i += 1) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

const WRONG_SHAPE_JSON = ["{}", "[]", "null", '{"files":-1,"bytesRead":"x","entries":[[1,2],[3]]}'];

function deleteHalf(files: readonly string[]): void {
  for (const [i, f] of files.entries()) {
    if (i % 2 === 0) rmSync(f);
  }
}

function scramble(files: readonly string[]): void {
  for (const [i, f] of files.entries()) writeFileSync(f, garbage(statSync(f).size, i));
}

function truncateHalf(files: readonly string[]): void {
  for (const f of files) truncateSync(f, Math.floor(statSync(f).size / 2));
}

function wrongShapeJson(files: readonly string[]): void {
  for (const [i, f] of files.entries()) writeFileSync(f, WRONG_SHAPE_JSON[i % WRONG_SHAPE_JSON.length] ?? "{}");
}

function deleteHalfScrambleRest(files: readonly string[]): void {
  for (const [i, f] of files.entries()) {
    if (i % 2 === 0) rmSync(f);
    else writeFileSync(f, garbage(statSync(f).size, i));
  }
}

const CORRUPTIONS: readonly { label: string; apply: (files: readonly string[]) => void }[] = [
  { label: "删掉一半文件", apply: deleteHalf },
  { label: "每个文件内容乱写成随机字节", apply: scramble },
  { label: "每个文件截掉后一半", apply: truncateHalf },
  { label: "每个文件换成形状不对的 JSON", apply: wrongShapeJson },
  { label: "删掉一半文件、剩下的乱写", apply: deleteHalfScrambleRest },
];

interface Verdict {
  readonly label: string;
  readonly exitCode: number | null;
  readonly matched: boolean;
  readonly mode: string | null;
  readonly scoreUnits: number;
}

async function judge(w: Workspace, sample: Sample, cacheDir: string): Promise<Verdict> {
  const { exitCode, output } = await runCheck(w, sample.text, cacheDir);
  return { label: sample.label, exitCode, matched: output.matched, mode: output.mode, scoreUnits: output.scoreUnits };
}

async function freshVerdicts(w: Workspace): Promise<Verdict[]> {
  const out: Verdict[] = [];
  for (const [i, sample] of JUDGED.entries()) out.push(await judge(w, sample, join(w.dir, `fresh-cache-${String(i)}`)));
  return out;
}

async function buildThenCorrupt(w: Workspace, cacheDir: string, apply: (files: readonly string[]) => void): Promise<void> {
  expect((await runUpdate(w, cacheDir)).files).toBe(2);
  const files = listCacheFiles(cacheDir);
  expect(files.length).toBeGreaterThan(0);
  apply(files);
}

it("criterion 4: 自检——新建缓存判这几段文字：两条正例查到、一条负例查不到", async () => {
  const fresh = await freshVerdicts(workspace());
  expect(fresh.map((v) => [v.exitCode, v.matched])).toEqual([[1, true], [1, true], [0, false]]);
});

it.each(CORRUPTIONS)("criterion 4: 缓存「$label」后先 update：不崩（退出码 0、files 仍为 2），之后 check 判的结果跟新建一样", async ({ apply }) => {
  const w = workspace();
  const fresh = await freshVerdicts(w);
  await buildThenCorrupt(w, w.cacheDir, apply);
  const rebuilt = await runUpdate(w);
  expect(rebuilt.files).toBe(2);
  const after: Verdict[] = [];
  for (const sample of JUDGED) after.push(await judge(w, sample, w.cacheDir));
  expect(after).toEqual(fresh);
});

it.each(CORRUPTIONS)("criterion 4: 缓存「$label」后直接 check：不崩，判的结果跟新建一样", async ({ apply }) => {
  const w = workspace();
  const fresh = await freshVerdicts(w);
  const after: Verdict[] = [];
  for (const [i, sample] of JUDGED.entries()) {
    const cacheDir = join(w.dir, `broken-cache-${String(i)}`);
    await buildThenCorrupt(w, cacheDir, apply);
    after.push(await judge(w, sample, cacheDir));
  }
  expect(after).toEqual(fresh);
});
