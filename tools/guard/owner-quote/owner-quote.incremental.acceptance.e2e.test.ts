// #320 验收预写（307-3）：第 3 条「增量」。
//   - 已入库的对话文件追加一句新原话后再 update：这次 bytesRead 等于追加的字节数；新原话随后能 check 到；
//   - 没变的文件不重读：再 update 一次 bytesRead 为 0；
//   - 对话文件被截短（大小变小）或换成别的文件（开头变了）：重读这份（bytesRead 等于这份的新大小），不报错、不漏。
// 「换成别的文件」用先写到别处再 rename 盖过去的办法（换了 inode），而且新文件比旧的大、新原话在开头，
// 只从旧位置接着读的做法会漏掉它。夹具摆法、子进程环境见 owner-quote-test-fixture.ts。
import { appendFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  OWNER,
  agyAiLine,
  agyOwnerLine,
  claudeOwnerLine,
  createWorkspace,
  fileSize,
  removeWorkspace,
  runCheck,
  runUpdate,
  type Workspace,
} from "./owner-quote-test-fixture.ts";

const NEW_CLAUDE_QUOTE = "以后每次合并之前都先在练习仓库里把整套流程跑一遍，确认没问题再去动真正的主干分支";
const NEW_AGY_QUOTE = "图表的配色改成两种颜色就够了，深色表示本周、浅色表示上周，别再用彩虹那一整套了";
const TRUNCATED_QUOTE = "通知只在任务失败或者等人拍板的时候才发，平时那些进度更新全部攒起来晚上一次发完";
const REPLACED_QUOTE = "新来的同事第一天只给只读权限，跟着带的人看完一整轮发布流程以后再给写权限";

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

async function checkExit(text: string): Promise<number | null> {
  return (await runCheck(workspace(), text)).exitCode;
}

const APPEND_CASES = [
  { label: "Claude Code", target: "claudeFile", line: claudeOwnerLine(NEW_CLAUDE_QUOTE), quote: NEW_CLAUDE_QUOTE },
  { label: "agy", target: "agyFile", line: agyOwnerLine(NEW_AGY_QUOTE), quote: NEW_AGY_QUOTE },
] as const;

it.each(APPEND_CASES)("criterion 3: 已入库的 $label 对话文件追加一句新原话后 update，bytesRead 等于追加的字节数，新原话随后能 check 到", async (c) => {
  const w = workspace();
  const cold = await runUpdate(w);
  expect({ files: cold.files, bytesRead: cold.bytesRead }).toEqual({ files: 2, bytesRead: fileSize(w.claudeFile) + fileSize(w.agyFile) });
  const probe = `顺带记一下：${c.quote}。`;
  expect(await checkExit(probe)).toBe(0);

  appendFileSync(w[c.target], c.line);
  const warm = await runUpdate(w);
  expect(warm.bytesRead).toBe(Buffer.byteLength(c.line, "utf8"));
  const hit = await runCheck(w, probe);
  expect({ exitCode: hit.exitCode, matched: hit.output.matched }).toEqual({ exitCode: 1, matched: true });
});

it("criterion 3: 没变的文件不重读——建库后再 update 一次 bytesRead 为 0，中间 check 过也一样", async () => {
  const w = workspace();
  expect((await runUpdate(w)).bytesRead).toBeGreaterThan(0);
  expect((await runUpdate(w)).bytesRead).toBe(0);
  expect(await checkExit("今天天气不错，我们去公园散步吧")).toBe(0);
  expect((await runUpdate(w)).bytesRead).toBe(0);
});

it("criterion 3: 已入库的 Claude Code 对话文件被原地截短（大小变小）——重读这份、不报错，新内容查得到，另一份不丢", async () => {
  const w = workspace();
  await runUpdate(w);
  const shorter = claudeOwnerLine(TRUNCATED_QUOTE);
  expect(Buffer.byteLength(shorter, "utf8")).toBeLessThan(fileSize(w.claudeFile));
  writeFileSync(w.claudeFile, shorter);

  const after = await runUpdate(w);
  expect(after.bytesRead).toBe(Buffer.byteLength(shorter, "utf8"));
  expect(await checkExit(`截短后的新要求：${TRUNCATED_QUOTE}`)).toBe(1);
  expect(await checkExit(`agy 那份的原话：${OWNER.zhMoney}`)).toBe(1);
});

it("criterion 3: 已入库的 agy 对话文件被换成开头不同、比原来大的另一份文件——重读这份、不报错，开头的新原话查得到，另一份不丢", async () => {
  const w = workspace();
  await runUpdate(w);
  const oldSize = fileSize(w.agyFile);
  const lines = [agyOwnerLine(REPLACED_QUOTE)];
  for (let i = 1; Buffer.byteLength(lines.join(""), "utf8") <= oldSize + 64; i += 1) {
    lines.push(agyAiLine(`第 ${String(i)} 步：先把权限表按部门排好，再逐个核对新账号能看到的目录`));
  }
  const replacement = lines.join("");
  const staged = join(w.dir, "replacement.jsonl");
  writeFileSync(staged, replacement);
  renameSync(staged, w.agyFile);
  expect(fileSize(w.agyFile)).toBeGreaterThan(oldSize);

  const after = await runUpdate(w);
  expect(after.bytesRead).toBe(Buffer.byteLength(replacement, "utf8"));
  expect(await checkExit(`换过以后的新要求：${REPLACED_QUOTE}`)).toBe(1);
  expect(await checkExit(`Claude Code 那份的原话：${OWNER.zhCard}`)).toBe(1);
});
