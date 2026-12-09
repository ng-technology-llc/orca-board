// #229 验收预写：第 6 条。五条目录检查（check:layout、check:deps 里的目录与命名规则）对 apps/board、apps/cli 打开、零报错；
// 两边各放一个 components/ 文件夹、一个 x-utils.ts、src/ 根上一个没登记的文件，各变红并点名。照 #221 tools-layout 验收测试的做法：
// 在临时目录里放一份整仓副本（git 跟踪的和没忽略的文件），不经 pnpm、直接执行 package.json 里那两个脚本的那一行。
// 副本的 node_modules 照原样重建：指向工作区包的相对链接留在副本里，其余指回本仓库。
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const WORK_PREFIX = join(tmpdir(), "orca-acceptance-229-");
const CHECK_SCRIPTS = ["check:layout", "check:deps"] as const;
const PackageScriptsSchema = z.object({ scripts: z.record(z.string(), z.string()) });
const MOD = "export const VALUE = 1;\n";
const OPENED_BLOCKS_FILE = "tools/layout/opened-blocks.ts";
const BLOCKS = ["apps/board", "apps/cli"] as const;

// 单子第 6 条点名的三种违反，两边各一次。x-utils.ts 放进单子定下的功能文件夹（看板 agents/、命令工具主干上已有的 ai-account/），
// 免得被当成「根上没登记的文件」报出来而不是因为「说不清职责的词」。components/ 报的是文件夹本身。
const VIOLATIONS = [
  { label: "看板放 components/ 文件夹", file: "apps/board/src/components/ExtraPanel.tsx", named: "apps/board/src/components" },
  { label: "看板功能文件夹里放 x-utils.ts", file: "apps/board/src/agents/x-utils.ts", named: "apps/board/src/agents/x-utils.ts" },
  { label: "看板 src/ 根上放没登记的文件", file: "apps/board/src/unregistered-entry.ts", named: "apps/board/src/unregistered-entry.ts" },
  { label: "命令工具放 components/ 文件夹", file: "apps/cli/src/components/extra-panel.ts", named: "apps/cli/src/components" },
  { label: "命令工具功能文件夹里放 x-utils.ts", file: "apps/cli/src/ai-account/x-utils.ts", named: "apps/cli/src/ai-account/x-utils.ts" },
  { label: "命令工具 src/ 根上放没登记的文件", file: "apps/cli/src/unregistered-entry.ts", named: "apps/cli/src/unregistered-entry.ts" },
] as const;
const workDirs: string[] = [];

afterEach(async () => {
  for (const dir of workDirs.splice(0)) {
    if (dir.startsWith(WORK_PREFIX)) await rm(dir, { recursive: true, force: true });
  }
});

interface RunResult {
  readonly code: number;
  readonly output: string;
}

function runCommand(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): Promise<RunResult> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", rejectRun);
    child.on("close", (code) => {
      resolveRun({ code: code ?? 1, output: Buffer.concat(chunks).toString("utf8") });
    });
  });
}

async function repoFiles(): Promise<string[]> {
  const listed = await runCommand("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], REPO_ROOT, process.env);
  return listed.output.split("\0").filter((rel) => rel.length > 0 && existsSync(join(REPO_ROOT, rel)));
}

async function writeFiles(repo: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(repo, rel)), { recursive: true });
    await writeFile(join(repo, rel), text);
  }
}

async function workspaceDirs(group: "apps" | "packages"): Promise<string[]> {
  const entries = (await readdir(join(REPO_ROOT, group))).map((entry) => `${group}/${entry}`);
  return entries.filter((dir) => existsSync(join(REPO_ROOT, dir, "package.json"))).sort();
}

function insideWorkspace(abs: string): boolean {
  const rel = relative(REPO_ROOT, abs);
  return !rel.startsWith("..") && !isAbsolute(rel) && !rel.split(sep).includes("node_modules");
}

// 指向工作区包的相对链接（如 @orca-board/contract -> ../../packages/contract）原样建在副本里，其余链接指回本仓库。
async function mirrorNodeModules(src: string, dst: string): Promise<void> {
  await mkdir(dst, { recursive: true });
  for (const name of await readdir(src)) {
    const from = join(src, name);
    const to = join(dst, name);
    const stat = await lstat(from);
    if (stat.isSymbolicLink()) {
      const target = await readlink(from);
      const keepRelative = !isAbsolute(target) && insideWorkspace(resolve(src, target));
      await symlink(keepRelative ? target : from, to);
    } else if (stat.isDirectory() && name.startsWith("@")) {
      await mirrorNodeModules(from, to);
    } else {
      await symlink(from, to);
    }
  }
}

async function makeRepoCopy(): Promise<{ repo: string; sandbox: string }> {
  const work = await mkdtemp(WORK_PREFIX);
  workDirs.push(work);
  const repo = join(work, "repo");
  await Promise.all((await repoFiles()).map(async (rel) => {
    await mkdir(dirname(join(repo, rel)), { recursive: true });
    await copyFile(join(REPO_ROOT, rel), join(repo, rel));
  }));
  const dirs = [".", ...(await workspaceDirs("apps")), ...(await workspaceDirs("packages"))];
  for (const dir of dirs.filter((d) => existsSync(join(REPO_ROOT, d, "node_modules")))) {
    await mirrorNodeModules(join(REPO_ROOT, dir, "node_modules"), join(repo, dir, "node_modules"));
  }
  await runCommand("git", ["init", "-q"], repo, process.env);
  await writeFiles(repo, { ".git/info/exclude": "node_modules\n" });
  return { repo, sandbox: join(work, "sandbox") };
}

function checkEnv(cwd: string, sandbox: string): NodeJS.ProcessEnv {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("VITEST")));
  return {
    ...inherited,
    PATH: [join(cwd, "node_modules", ".bin"), process.env["PATH"] ?? ""].join(delimiter),
    ORCA_HOME: join(sandbox, "orca-home"),
    HC_SESSION: `orca-acceptance-229-${String(process.pid)}`,
    XDG_CONFIG_HOME: join(sandbox, "xdg", "config"),
    XDG_DATA_HOME: join(sandbox, "xdg", "data"),
    XDG_STATE_HOME: join(sandbox, "xdg", "state"),
  };
}

// 不经 pnpm：在临时目录里跑 pnpm 会自动装依赖、顺着 node_modules 链接改坏本仓库。
async function runChecks(repo: string, sandbox: string): Promise<{ failed: boolean; output: string }> {
  await runCommand("git", ["add", "-A"], repo, process.env);
  const { scripts } = parseJson(await readFile(join(repo, "package.json"), "utf8"), PackageScriptsSchema);
  const results = await Promise.all(CHECK_SCRIPTS.map(async (name) => {
    const script = scripts[name];
    if (script === undefined || /\bpnpm\b/u.test(script)) {
      throw new Error(`package.json 的 ${name} 必须存在且不再调用 pnpm（验收测试直接执行这一行）：${String(script)}`);
    }
    const result = await runCommand("sh", ["-c", script], repo, checkEnv(repo, sandbox));
    return { failed: result.code !== 0, output: `\n[${name} exit ${String(result.code)}]\n${result.output}` };
  }));
  return { failed: results.some((r) => r.failed), output: results.map((r) => r.output).join("") };
}

// 已打开块的清单就是 tools/layout/opened-blocks.ts（#210 验收已认定）；照里面 "packages/host-runtime" 那一行的写法认一块一行。
const LIST_ANCHOR = "packages/host-runtime";

interface ListLine {
  readonly file: string;
  readonly lines: readonly string[];
  readonly index: number;
  readonly prefix: string;
}

function blockToken(block: string): RegExp {
  return new RegExp(`(?<![\\w./-])${block.replaceAll("/", "\\/")}(?![\\w/-])`, "u");
}

async function findListAnchor(repo: string): Promise<ListLine> {
  const file = join(repo, OPENED_BLOCKS_FILE);
  const lines = (await readFile(file, "utf8")).split("\n");
  const hits: number[] = [];
  lines.forEach((line, index) => {
    if (blockToken(LIST_ANCHOR).test(line) && !/^\s*(?:\/\/|\/?\*|#)/u.test(line)) hits.push(index);
  });
  const [index] = hits;
  if (hits.length !== 1 || index === undefined) {
    throw new Error(`${OPENED_BLOCKS_FILE} 里含 "${LIST_ANCHOR}" 的非注释行应恰好 1 行，实际 ${String(hits.length)} 行`);
  }
  const line = lines[index] ?? "";
  const match = blockToken(LIST_ANCHOR).exec(line);
  return { file, lines, index, prefix: line.slice(0, match?.index ?? 0).trimStart() };
}

function isListed(anchor: ListLine, block: string): boolean {
  return anchor.lines.some((line) => line.trimStart().startsWith(anchor.prefix + block) && blockToken(block).test(line));
}

async function openBlock(repo: string, block: string): Promise<void> {
  const anchor = await findListAnchor(repo);
  if (isListed(anchor, block)) return;
  const line = (anchor.lines[anchor.index] ?? "").replace(blockToken(LIST_ANCHOR), block);
  const added = /^\s*["'`{[]/u.test(line) && !/,\s*$/u.test(line) ? `${line.trimEnd()},` : line;
  await writeFile(anchor.file, [...anchor.lines.slice(0, anchor.index), added, ...anchor.lines.slice(anchor.index)].join("\n"));
}

function linesMentioning(output: string, needle: string): string[] {
  return output.split("\n").filter((line) => line.includes(needle));
}

it.each(BLOCKS)("第 6 条：%s 登记在 tools/layout/opened-blocks.ts 的已打开块清单里", async (block) => {
  const anchor = await findListAnchor(REPO_ROOT);
  expect(isListed(anchor, block), `${OPENED_BLOCKS_FILE} 里还没有 "${block}" 这一行`).toBe(true);
});

it("第 6 条：apps/board、apps/cli 都打开时，在真仓库上整仓 check:layout 和 check:deps 零报错", async () => {
  const { repo, sandbox } = await makeRepoCopy();
  for (const block of BLOCKS) await openBlock(repo, block);
  const result = await runChecks(repo, sandbox);
  expect(result.failed, result.output).toBe(false);
});

it.each(VIOLATIONS)("第 6 条：故意违反——$label（$file），检查变红并点名", async ({ file, named }) => {
  const { repo, sandbox } = await makeRepoCopy();
  await writeFiles(repo, { [file]: MOD });
  const result = await runChecks(repo, sandbox);
  expect(result.failed, result.output).toBe(true);
  expect(linesMentioning(result.output, named), result.output).not.toEqual([]);
});
