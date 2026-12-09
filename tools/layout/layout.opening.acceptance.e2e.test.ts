// #195 验收预写：第 1、5 条（按块打开）。第 1 条的「主干零报错」直接在本仓库跑 check:layout 和 check:deps；
// 其余在小的临时 git 仓库里跑（根配置 + tools/ + 真的 packages/host-runtime + 其余工作区包的空壳），
// 两个脚本都不经 pnpm、直接执行脚本那一行。
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve, sep } from "node:path";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const WORK_PREFIX = join(tmpdir(), "orca-acceptance-195-");
const CHECK_SCRIPTS = ["check:layout", "check:deps"] as const;
const PackageScriptsSchema = z.object({ scripts: z.record(z.string(), z.string()) });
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

async function trackedFiles(prefix: string): Promise<string[]> {
  const args = ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", prefix];
  const listed = await runCommand("git", args, REPO_ROOT, process.env);
  return listed.output.split("\0").filter((rel) => rel.length > 0 && existsSync(join(REPO_ROOT, rel)));
}

async function copyFromRepo(repo: string, rels: readonly string[]): Promise<void> {
  await Promise.all(rels.map(async (rel) => {
    await mkdir(dirname(join(repo, rel)), { recursive: true });
    await copyFile(join(REPO_ROOT, rel), join(repo, rel));
  }));
}

async function writeFiles(repo: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(repo, rel)), { recursive: true });
    await writeFile(join(repo, rel), text);
  }
}

async function workspaceDirs(): Promise<string[]> {
  const groups = await Promise.all(["apps", "packages"].map(async (group) =>
    (await readdir(join(REPO_ROOT, group))).map((entry) => `${group}/${entry}`)));
  return groups.flat().filter((dir) => existsSync(join(REPO_ROOT, dir, "package.json")));
}

// 小仓库：根上登记过的配置文件、tools/、真的 packages/host-runtime；其余工作区包只留 package.json 和空入口。
async function makeSmallRepo(): Promise<{ repo: string; sandbox: string }> {
  const work = await mkdtemp(WORK_PREFIX);
  workDirs.push(work);
  const repo = join(work, "repo");
  const rootFiles = (await trackedFiles(".")).filter((rel) => !rel.includes("/"));
  await copyFromRepo(repo, [...rootFiles, ...(await trackedFiles("tools")), ...(await trackedFiles("packages/host-runtime"))]);
  for (const dir of await workspaceDirs()) {
    if (dir === "packages/host-runtime") continue;
    await copyFromRepo(repo, [`${dir}/package.json`]);
    await writeFiles(repo, { [`${dir}/src/index.ts`]: "export {};\n" });
  }
  await symlink(join(REPO_ROOT, "node_modules"), join(repo, "node_modules"));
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
    HC_SESSION: `orca-acceptance-195-${String(process.pid)}`,
    XDG_CONFIG_HOME: join(sandbox, "xdg", "config"),
    XDG_DATA_HOME: join(sandbox, "xdg", "data"),
    XDG_STATE_HOME: join(sandbox, "xdg", "state"),
  };
}

// 不经 pnpm：在临时仓库里跑 pnpm 会自动装依赖、顺着 node_modules 软链改坏本仓库的链接。
async function runChecks(repo: string, sandbox: string): Promise<{ failed: boolean; output: string }> {
  await runCommand("git", ["add", "-A"], repo, process.env);
  const { scripts } = parseJson(await readFile(join(repo, "package.json"), "utf8"), PackageScriptsSchema);
  let failed = false;
  let output = "";
  for (const name of CHECK_SCRIPTS) {
    const script = scripts[name];
    if (script === undefined || /\bpnpm\b/u.test(script)) {
      throw new Error(`package.json 的 ${name} 必须存在且不再调用 pnpm（验收测试直接执行这一行）：${String(script)}`);
    }
    const result = await runCommand("sh", ["-c", script], repo, checkEnv(repo, sandbox));
    failed = failed || result.code !== 0;
    output += `\n[${name} exit ${String(result.code)}]\n${result.output}`;
  }
  return { failed, output };
}

// 「已打开的块」清单：tools/layout/ 下（不算测试和夹具）唯一一行写着 "packages/host-runtime" 的非注释行。
// 打开新块 = 照这一行、把路径换成新块、在它前面加一行（第 5 条：只要在一处清单加一行）。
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

async function layoutSourceFiles(repo: string): Promise<string[]> {
  const root = join(repo, "tools", "layout");
  if (!existsSync(root)) throw new Error("tools/layout/ 不存在：目录检查和已打开块的清单还没做");
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && !/\.test\.tsx?$|-test-fixture\.ts$/u.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => !file.includes(`${sep}testing${sep}`));
}

async function findListAnchor(repo: string): Promise<ListLine> {
  const hits: ListLine[] = [];
  for (const file of await layoutSourceFiles(repo)) {
    const lines = (await readFile(file, "utf8")).split("\n");
    lines.forEach((line, index) => {
      const match = blockToken(LIST_ANCHOR).exec(line);
      if (match !== null && !/^\s*(?:\/\/|\/?\*|#)/u.test(line)) {
        hits.push({ file, lines, index, prefix: line.slice(0, match.index).trimStart() });
      }
    });
  }
  const [hit] = hits;
  const where = hits.map((h) => `${relative(repo, h.file)}:${String(h.index + 1)}`).join("、");
  if (hits.length !== 1 || hit === undefined) {
    throw new Error(`已打开块的清单应在 tools/layout/ 下、一块一行；含 "${LIST_ANCHOR}" 的非注释行应恰好 1 行，实际 ${String(hits.length)} 行 ${where}`);
  }
  if (/\b(?:const|let|var|export)\b/u.test(hit.lines[hit.index] ?? "")) {
    throw new Error(`已打开块的清单要一块单独一行（不和声明写在同一行），才能「加一行就打开」：${where}`);
  }
  return hit;
}

function isListed(anchor: ListLine, block: string): boolean {
  return anchor.lines.some((line) => line.trimStart().startsWith(anchor.prefix + block) && blockToken(block).test(line));
}

async function openBlock(repo: string, block: string): Promise<void> {
  const anchor = await findListAnchor(repo);
  if (isListed(anchor, block)) return;
  const added = (anchor.lines[anchor.index] ?? "").replace(blockToken(LIST_ANCHOR), block);
  const entry = /^\s*["'`{[]/u.test(added) && !/,\s*$/u.test(added) ? `${added.trimEnd()},` : added;
  const lines = [...anchor.lines.slice(0, anchor.index), entry, ...anchor.lines.slice(anchor.index)];
  await writeFile(anchor.file, lines.join("\n"));
}

function linesMentioning(output: string, needle: string): string[] {
  return output.split("\n").filter((line) => line.includes(needle));
}

async function pickUnopenedBlock(repo: string, candidates: readonly string[]): Promise<string> {
  const anchor = await findListAnchor(repo);
  const block = candidates.find((candidate) => !isListed(anchor, candidate));
  if (block === undefined) throw new Error(`候选块都已打开，本条该随 #160 最后一步一起改：${candidates.join("、")}`);
  return block;
}

async function makeSandbox(): Promise<string> {
  const work = await mkdtemp(WORK_PREFIX);
  workDirs.push(work);
  return work;
}

async function runChecksInPlace(cwd: string, sandbox: string): Promise<{ failed: boolean; output: string }> {
  const { scripts } = parseJson(await readFile(join(cwd, "package.json"), "utf8"), PackageScriptsSchema);
  const results = await Promise.all(CHECK_SCRIPTS.map(async (name) => {
    const result = await runCommand("sh", ["-c", scripts[name] ?? `echo missing script ${name}; exit 1`], cwd, checkEnv(cwd, sandbox));
    return { failed: result.code !== 0, output: `\n[${name} exit ${String(result.code)}]\n${result.output}` };
  }));
  return { failed: results.some((r) => r.failed), output: results.map((r) => r.output).join("") };
}

const MOD = "export const VALUE = 1;\n";
const UNOPENED_CANDIDATES = ["packages/outbound-args", "packages/leak-scan", "packages/contract", "apps/cli", "apps/board", "apps/server"];

it("第 1 条：主干（本仓库现状）上 check:layout 和 check:deps 零报错", async () => {
  const result = await runChecksInPlace(REPO_ROOT, await makeSandbox());
  expect(result.failed, result.output).toBe(false);
});

it("第 1 条：host-runtime 已打开——components/ 放进 host-runtime 变红；同样放进没打开的 apps/server 不查、照样绿", async () => {
  const { repo, sandbox } = await makeSmallRepo();
  await writeFiles(repo, { "apps/server/src/components/port-view.ts": MOD });
  const unopened = await runChecks(repo, sandbox);
  expect(unopened.failed, unopened.output).toBe(false);
  await writeFiles(repo, { "packages/host-runtime/src/components/port-view.ts": MOD });
  const opened = await runChecks(repo, sandbox);
  expect(opened.failed, opened.output).toBe(true);
  expect(opened.output).toContain("host-runtime/src/components");
  expect(linesMentioning(opened.output, "apps/server/src/components")).toEqual([]);
});

it("第 5 条：照 host-runtime 那行在已打开块清单里加一行，新块立刻开始查（同一个 -utils 文件从不报变成报）", async () => {
  const { repo, sandbox } = await makeSmallRepo();
  const block = await pickUnopenedBlock(repo, UNOPENED_CANDIDATES);
  await writeFiles(repo, { [`${block}/src/sample-utils.ts`]: MOD });
  const before = await runChecks(repo, sandbox);
  expect(before.failed, before.output).toBe(false);
  expect(linesMentioning(before.output, "sample-utils")).toEqual([]);
  await openBlock(repo, block);
  const after = await runChecks(repo, sandbox);
  expect(after.failed, after.output).toBe(true);
  expect(after.output).toContain(`${block}/src/sample-utils`);
});
