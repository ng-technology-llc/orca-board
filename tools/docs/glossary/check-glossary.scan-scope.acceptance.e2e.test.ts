// #248（#239 拆出的 239-1）验收预写：标准 2「扫的范围不缩」，词汇表检查这一份。
// 在真实仓库上跑词汇表检查的命令行入口（pnpm run check:glossary 跑的同一个文件），它报的
// 「读入 N 个正式词、M 个『别说』词，扫描 K 个文件」，要跟这里独立算出来的三个数一模一样：
// - 文件：git ls-files 列出的已跟踪和未跟踪（不含被忽略）的文件，按下面抄写的扫描规则筛，再去掉读不到、不是普通文件、含 NUL 字节的；
// - 正式词、「别说」词：按词汇表的写法（`**正式词**：`、`_别说_：词1、词2`，跳过代码块）数 GLOSSARY.md。
// 扫描规则是照 #248 开工时（a6d0708）tools/docs/glossary/parser.ts 的 classifyScanTarget 另写的一份，不引被测代码。
// 这条在主干上就该过：它守的是「改快了以后扫的范围跟原来一样」，不是「先写成跑不过」。
// 放在 e2e：它真跑一遍全仓扫描，慢机器上耗时跟被提速的那条测试同量级。
import { execFile } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const GLOSSARY_PATH = "GLOSSARY.md";
const CLI_PATH = "tools/docs/glossary/check-glossary.ts";

interface Run {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

function run(command: string, args: readonly string[]): Promise<Run> {
  return new Promise((resolveRun, rejectRun) => {
    execFile(command, args, { cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error === null) {
        resolveRun({ exitCode: 0, stdout, stderr });
        return;
      }
      if (typeof error.code === "number") {
        resolveRun({ exitCode: error.code, stdout, stderr });
        return;
      }
      rejectRun(new Error(`${command} 没跑起来：${error.message}`, { cause: error }));
    });
  });
}

// ---- 扫描规则（a6d0708 的 classifyScanTarget，按同样的先后次序另写）----

function isCharterTarget(path: string): boolean | null {
  if (!path.startsWith("packages/charters/")) return null;
  if (/\.test\.[^/]+$/u.test(path)) return null;
  return /\.(?:md|txt|yml|yaml)$/u.test(path) ? true : null;
}

function isGithubTemplateTarget(path: string): boolean | null {
  if (path.startsWith(".github/ISSUE_TEMPLATE/")) {
    return /\.(?:md|yml|yaml)$/u.test(path);
  }
  if (
    path === ".github/pull_request_template.md" ||
    path === ".github/PULL_REQUEST_TEMPLATE.md" ||
    (path.startsWith(".github/PULL_REQUEST_TEMPLATE/") && path.endsWith(".md"))
  ) {
    return true;
  }
  return null;
}

function isProductSourceTarget(path: string): boolean {
  if (path.split("/").includes("__tests__")) return false;
  if (path === "index.html" || /^(?:src|web|apps|packages|public)\/(?:.+\/)?[^/]+\.html$/u.test(path)) {
    return !path.endsWith(".test.html");
  }
  if (/^(?:src|web|apps|packages)\/(?:.+\/)?[^/]+\.(?:ts|tsx|js|jsx)$/u.test(path)) {
    return !path.endsWith(".d.ts") && !/\.test\.(?:ts|tsx|js|jsx)$/u.test(path);
  }
  return false;
}

function isScanTarget(path: string): boolean {
  if (path === GLOSSARY_PATH) return true;
  if (/^[^/]+\.md$/u.test(path)) return true;
  if (path.startsWith("docs/") && path.endsWith(".md")) return !path.startsWith("docs/research/");
  const charter = isCharterTarget(path);
  if (charter !== null) return charter;
  const template = isGithubTemplateTarget(path);
  if (template !== null) return template;
  return isProductSourceTarget(path);
}

async function isReadableTextFile(path: string): Promise<boolean> {
  let isFile: boolean;
  try {
    isFile = (await lstat(join(REPO_ROOT, path))).isFile();
  } catch (err: unknown) {
    // git ls-files 列出了、但工作区里已经删掉的文件，词汇表检查也跳过。
    if (err instanceof Error && "code" in err && err.code === "ENOENT") return false;
    throw err;
  }
  return isFile && !(await readFile(join(REPO_ROOT, path))).includes(0);
}

async function expectedScannedFiles(): Promise<number> {
  const listed = await run("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]);
  expect(listed.exitCode).toBe(0);
  const paths = [...new Set([GLOSSARY_PATH, ...listed.stdout.split("\0").filter((p) => p.length > 0)])];
  const readable = await Promise.all(paths.filter(isScanTarget).map(isReadableTextFile));
  return readable.filter(Boolean).length;
}

// ---- 词汇表条目（`**正式词**：` 每个算一个，重复的不算；`_别说_：` 每个词算一个，每个正式词只认第一行）----

interface Fence {
  readonly char: string;
  readonly length: number;
}

// 代码块（``` 或 ~~~ 围起来的）里的行不算词条。返回处理完这一行之后的代码块状态，和这一行要不要跳过。
function stepFence(line: string, fence: Fence | null): { readonly fence: Fence | null; readonly skip: boolean } {
  if (fence !== null) {
    const close = (fence.char === "`" ? /^ {0,3}(`{3,})[ \t]*$/u : /^ {0,3}(~{3,})[ \t]*$/u).exec(line)?.[1];
    return { fence: close !== undefined && close.length >= fence.length ? null : fence, skip: true };
  }
  const open = /^ {0,3}(`{3,})[^`]*$/u.exec(line)?.[1] ?? /^ {0,3}(~{3,}).*$/u.exec(line)?.[1];
  return open === undefined ? { fence: null, skip: false } : { fence: { char: open.charAt(0), length: open.length }, skip: true };
}

interface EntryState {
  readonly formal: Set<string>;
  avoid: number;
  current: { hasAvoid: boolean } | null;
}

function countEntryLine(line: string, state: EntryState): void {
  if (/^ {0,3}#{1,6}(?:[ \t]+.*|[ \t]*)$/u.test(line)) {
    state.current = null;
    return;
  }
  const term = /^\*\*([^*\r\n]*)\*\*[：:]/u.exec(line)?.[1]?.trim();
  if (term !== undefined) {
    if (term.length > 0) state.formal.add(term);
    state.current = term.length > 0 ? { hasAvoid: false } : null;
    return;
  }
  const avoidList = /^_别说_[：:][ \t]*(.*)$/u.exec(line)?.[1];
  if (avoidList === undefined || state.current === null || state.current.hasAvoid) return;
  state.current.hasAvoid = true;
  state.avoid += avoidList.split(/[、，,]/u).filter((item) => item.trim().length > 0).length;
}

function countGlossaryEntries(text: string): { readonly formal: number; readonly avoid: number } {
  const state: EntryState = { formal: new Set(), avoid: 0, current: null };
  let fence: Fence | null = null;
  for (const line of (text.startsWith("\uFEFF") ? text.slice(1) : text).split(/\r?\n/u)) {
    const step = stepFence(line, fence);
    fence = step.fence;
    if (!step.skip) countEntryLine(line, state);
  }
  return { formal: state.formal.size, avoid: state.avoid };
}

it("词汇表检查在真实仓库上扫到的文件数、正式词数、「别说」词数，跟按 git ls-files 和扫描规则独立算出来的一致", async () => {
  const [cli, scannedFiles, glossaryText] = await Promise.all([
    run(process.execPath, [CLI_PATH]),
    expectedScannedFiles(),
    readFile(join(REPO_ROOT, GLOSSARY_PATH), "utf8"),
  ]);
  expect({ exitCode: cli.exitCode, stderr: cli.stderr.trim() }).toEqual({ exitCode: 0, stderr: "" });
  const reported = /读入 (\d+) 个正式词、(\d+) 个「别说」词，扫描 (\d+) 个文件/u.exec(cli.stdout);
  expect(reported).not.toBeNull();
  const entries = countGlossaryEntries(glossaryText);
  expect({
    formal: Number(reported?.[1]),
    avoid: Number(reported?.[2]),
    files: Number(reported?.[3]),
  }).toEqual({ formal: entries.formal, avoid: entries.avoid, files: scannedFiles });
  expect(scannedFiles).toBeGreaterThan(100);
});
