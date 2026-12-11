import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { checkTextAgainstOwnerQuoteCache, updateOwnerQuoteCache } from "../index.ts";

const tempDirs: string[] = [];
const DAY_MS = 86_400_000;

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function writeJsonl(filePath: string, lines: readonly unknown[], mtimeMs?: number): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, lines.map((item) => `${JSON.stringify(item)}\n`).join(""), "utf8");
  if (mtimeMs !== undefined) {
    utimesSync(filePath, new Date(mtimeMs), new Date(mtimeMs));
  }
}

function appendJsonl(filePath: string, lines: readonly unknown[], mtimeMs?: number): void {
  appendFileSync(filePath, lines.map((item) => `${JSON.stringify(item)}\n`).join(""), "utf8");
  if (mtimeMs !== undefined) {
    utimesSync(filePath, new Date(mtimeMs), new Date(mtimeMs));
  }
}

function checkBatch(params: {
  readonly roots: readonly string[];
  readonly cacheDir: string;
  readonly excludeFile?: string;
  readonly nowMs?: number;
  readonly texts: readonly string[];
}): readonly boolean[] {
  return params.texts.map(
    (text) =>
      checkTextAgainstOwnerQuoteCache({
        roots: params.roots,
        cacheDir: params.cacheDir,
        ...(params.excludeFile !== undefined ? { excludeFile: params.excludeFile } : {}),
        ...(params.nowMs !== undefined ? { nowMs: params.nowMs } : {}),
        text,
      }).matched,
  );
}

it("finding 1: incremental append in an excluded cwd does not drop a conversation that started outside the exclude prefix", () => {
  const dir = makeTempDir("oq-reg1-");
  const claudeRoot = join(dir, "claude");
  const incCache = join(dir, "inc-cache");
  const coldCache = join(dir, "cold-cache");
  const excludeFile = join(dir, "exclude.txt");
  writeFileSync(excludeFile, "cwd /repo/role-worktrees\n", "utf8");

  const q1 = "主仓库里的第一条需求说明：发布流水线必须在全部检查通过后才能触发签名";
  const q2 = "后来切到子工作树目录之后补了一句：顺便把构建产物的校验和也一起打出来";
  const sessionFile = join(claudeRoot, "projects", "-repo-main", "sess-cd.jsonl");

  writeJsonl(sessionFile, [
    { type: "user", sessionId: "sess-cd", cwd: "/repo/owner-main", message: { role: "user", content: q1 } },
  ]);
  updateOwnerQuoteCache({ roots: [claudeRoot], cacheDir: incCache, excludeFile });

  appendJsonl(sessionFile, [
    { type: "user", sessionId: "sess-cd", cwd: "/repo/role-worktrees/worker-1", message: { role: "user", content: q2 } },
  ]);
  updateOwnerQuoteCache({ roots: [claudeRoot], cacheDir: incCache, excludeFile });

  const incRes = checkBatch({ roots: [claudeRoot], cacheDir: incCache, excludeFile, texts: [q1, q2] });
  const coldRes = checkBatch({ roots: [claudeRoot], cacheDir: coldCache, excludeFile, texts: [q1, q2] });
  expect({ incRes, coldRes }).toEqual({ incRes: [true, true], coldRes: [true, true] });
});

it("finding 2: changing exclude list still catches already-cached conversations even when the file was also appended", () => {
  const dir = makeTempDir("oq-reg2-");
  const claudeRoot = join(dir, "claude");
  const incCache = join(dir, "inc-cache");
  const coldCache = join(dir, "cold-cache");
  const excludeFile = join(dir, "exclude.txt");
  writeFileSync(excludeFile, "", "utf8");

  const q1 = "这条对话最初建立在角色工作树目录下面，建库时排除清单里还没有写它";
  const q2 = "后来清单里加上了工作目录前缀，同时这份对话末尾又追加了一条新消息";
  const sessionFile = join(claudeRoot, "projects", "-repo-role", "sess-appended.jsonl");

  writeJsonl(sessionFile, [
    { type: "user", sessionId: "sess-appended", cwd: "/repo/role-worktrees/alpha", message: { role: "user", content: q1 } },
  ]);
  updateOwnerQuoteCache({ roots: [claudeRoot], cacheDir: incCache, excludeFile });

  writeFileSync(excludeFile, "cwd /repo/role-worktrees\n", "utf8");
  appendJsonl(sessionFile, [
    { type: "user", message: { role: "user", content: q2 } },
  ]);
  updateOwnerQuoteCache({ roots: [claudeRoot], cacheDir: incCache, excludeFile });

  const incAfterFirst = checkBatch({ roots: [claudeRoot], cacheDir: incCache, excludeFile, texts: [q1, q2] });
  updateOwnerQuoteCache({ roots: [claudeRoot], cacheDir: incCache, excludeFile });
  const incAfterSecond = checkBatch({ roots: [claudeRoot], cacheDir: incCache, excludeFile, texts: [q1, q2] });
  const coldRes = checkBatch({ roots: [claudeRoot], cacheDir: coldCache, excludeFile, texts: [q1, q2] });
  expect({ incAfterFirst, incAfterSecond, coldRes }).toEqual({
    incAfterFirst: [false, false],
    incAfterSecond: [false, false],
    coldRes: [false, false],
  });
});

it("finding 3: timestamp-less messages refresh their effective time when file mtime advances on append", () => {
  const dir = makeTempDir("oq-reg3-");
  const claudeRoot = join(dir, "claude");
  const incCache = join(dir, "inc-cache");
  const coldCache = join(dir, "cold-cache");
  const nowMs = Date.parse("2026-12-10T08:00:00.000Z");
  const twentyDaysAgo = nowMs - 20 * DAY_MS;

  const qOldNoTs = "二十天前写入的无时间戳消息：文件本身没有记录时间戳字段，当时按旧修改时间落在窗口外";
  const qNewNoTs = "今天又往同一份文件追加了一句无时间戳消息：文件修改时间更新成今天后两者都应查得到";
  const sessionFile = join(claudeRoot, "projects", "-repo-nots", "sess-nots.jsonl");

  writeJsonl(sessionFile, [{ type: "user", message: { role: "user", content: qOldNoTs } }], twentyDaysAgo);
  updateOwnerQuoteCache({ roots: [claudeRoot], cacheDir: incCache });
  expect(checkBatch({ roots: [claudeRoot], cacheDir: incCache, nowMs, texts: [qOldNoTs] })).toEqual([false]);

  appendJsonl(sessionFile, [{ type: "user", message: { role: "user", content: qNewNoTs } }], nowMs);
  updateOwnerQuoteCache({ roots: [claudeRoot], cacheDir: incCache });

  const incRes = checkBatch({ roots: [claudeRoot], cacheDir: incCache, nowMs, texts: [qOldNoTs, qNewNoTs] });
  const coldRes = checkBatch({ roots: [claudeRoot], cacheDir: coldCache, nowMs, texts: [qOldNoTs, qNewNoTs] });
  expect({ incRes, coldRes }).toEqual({ incRes: [true, true], coldRes: [true, true] });
});

it("finding 4: recognizes [orca-board:role] wrapped in <hc from=...> and excludes paired <hc> wrapper content", () => {
  const dir = makeTempDir("oq-reg4-");
  const agyRoot = join(dir, "agy");
  const claudeRoot = join(dir, "claude");
  const incCache = join(dir, "inc-cache");
  const coldCache = join(dir, "cold-cache");

  const agyRoleQ1 = "实机真样式的角色派单：你负责把配置文件校验器的全部边界错误码补充完整并且写进测试";
  const agyRoleQ2 = "角色对话里后面追加的第二句提示：顺便检查一下默认路径回退逻辑有没有漏掉相对路径";
  const claudeRoleQ = "这是从另一家助手经发信标签包进来的角色任务：把旧版缓存迁移说明写进操作手册";
  const normalHcQ = "这是一条没有角色记号的普通消息：经由协调通道转发过来的需求说明必须照常排除出原话库";

  const agyRoleFile = join(agyRoot, "brain", "agy-hc-role", ".system_generated", "logs", "transcript.jsonl");
  writeJsonl(agyRoleFile, [
    {
      step_index: 0,
      type: "USER_INPUT",
      status: "DONE",
      content: `<USER_REQUEST>\n<hc from="t18f lead-orca-board-307">[orca-board:role] worker.simple orca-board-307\n${agyRoleQ1}\n</hc>\n</USER_REQUEST>\n<ADDITIONAL_METADATA>cursor on line 1</ADDITIONAL_METADATA>`,
    },
    { step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", content: "收到，开始处理。" },
  ]);
  const agyNormalFile = join(agyRoot, "brain", "agy-hc-normal", ".system_generated", "logs", "transcript.jsonl");
  writeJsonl(agyNormalFile, [
    {
      step_index: 0,
      type: "USER_INPUT",
      status: "DONE",
      content: `<USER_REQUEST>\n<hc from="t18f lead-orca-board-307">${normalHcQ}\n</hc>\n</USER_REQUEST>`,
    },
  ]);
  const claudeRoleFile = join(claudeRoot, "projects", "-repo-hc", "claude-hc-role.jsonl");
  writeJsonl(claudeRoleFile, [
    {
      type: "user",
      message: { role: "user", content: `<hc from="t18f lead-orca-board-307">\n[orca-board:role] reviewer\n${claudeRoleQ}\n</hc>` },
    },
  ]);

  updateOwnerQuoteCache({ roots: [agyRoot, claudeRoot], cacheDir: incCache });
  appendJsonl(agyRoleFile, [
    { step_index: 2, type: "USER_INPUT", status: "DONE", content: `<USER_REQUEST>${agyRoleQ2}</USER_REQUEST>` },
  ]);
  updateOwnerQuoteCache({ roots: [agyRoot, claudeRoot], cacheDir: incCache });

  const texts = [agyRoleQ1, agyRoleQ2, claudeRoleQ, normalHcQ];
  const incRes = checkBatch({ roots: [agyRoot, claudeRoot], cacheDir: incCache, texts });
  const coldRes = checkBatch({ roots: [agyRoot, claudeRoot], cacheDir: coldCache, texts });
  expect({ incRes, coldRes }).toEqual({
    incRes: [false, false, false, false],
    coldRes: [false, false, false, false],
  });
});
