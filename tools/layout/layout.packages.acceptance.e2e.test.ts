// #210 验收预写：第 4 条。五条目录检查（check:layout、check:deps 里的目录与命名规则）对 packages/ 下所有包打开、零报错；
// 在 contract、leak-scan 里各故意违反一次变红。照 #195 验收测试的做法：在临时目录里放一份整仓副本（git 跟踪的和没忽略的文件），
// 不经 pnpm、直接执行 package.json 里那两个脚本的那一行。副本的 node_modules 照原样重建：指向工作区包的相对链接留在副本里，
// 其余指回本仓库，免得 @orca-board/* 解析回本仓库的源码。
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const WORK_PREFIX = join(tmpdir(), "orca-acceptance-210-");
const CHECK_SCRIPTS = ["check:layout", "check:deps"] as const;
const PackageScriptsSchema = z.object({ scripts: z.record(z.string(), z.string()) });
const MOD = "export const VALUE = 1;\n";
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
    HC_SESSION: `orca-acceptance-210-${String(process.pid)}`,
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

// 「已打开的块」清单：tools/layout/ 下（不算测试和夹具）唯一一行写着 "packages/host-runtime" 的非注释行（同 #195 验收测试的认法）。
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
  const entries = await readdir(join(repo, "tools", "layout"), { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && !/\.test\.tsx?$|-test-fixture\.ts$/u.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => !file.includes(`${sep}testing${sep}`));
  const hits: ListLine[] = [];
  for (const file of files) {
    const lines = (await readFile(file, "utf8")).split("\n");
    lines.forEach((line, index) => {
      const match = blockToken(LIST_ANCHOR).exec(line);
      if (match !== null && !/^\s*(?:\/\/|\/?\*|#)/u.test(line)) {
        hits.push({ file, lines, index, prefix: line.slice(0, match.index).trimStart() });
      }
    });
  }
  const [hit] = hits;
  if (hits.length !== 1 || hit === undefined) {
    throw new Error(`已打开块的清单应在 tools/layout/ 下、一块一行；含 "${LIST_ANCHOR}" 的非注释行应恰好 1 行，实际 ${String(hits.length)} 行`);
  }
  return hit;
}

function isListed(anchor: ListLine, block: string): boolean {
  return anchor.lines.some((line) => line.trimStart().startsWith(anchor.prefix + block) && blockToken(block).test(line));
}

async function openBlocks(repo: string, blocks: readonly string[]): Promise<void> {
  const anchor = await findListAnchor(repo);
  const added = blocks.filter((block) => !isListed(anchor, block)).map((block) => {
    const line = (anchor.lines[anchor.index] ?? "").replace(blockToken(LIST_ANCHOR), block);
    return /^\s*["'`{[]/u.test(line) && !/,\s*$/u.test(line) ? `${line.trimEnd()},` : line;
  });
  const lines = [...anchor.lines.slice(0, anchor.index), ...added, ...anchor.lines.slice(anchor.index)];
  await writeFile(anchor.file, lines.join("\n"));
}

function linesMentioning(output: string, needle: string): string[] {
  return output.split("\n").filter((line) => line.includes(needle));
}

// 往包里放两处违规：功能文件夹里一个带开发批次词的 segment9-x.ts；shared/ 里一个只被这一个功能引的文件。
function violations(pkg: string, feature: string): Readonly<Record<string, string>> {
  return {
    [`${pkg}/src/${feature}/segment9-x.ts`]: MOD,
    [`${pkg}/src/shared/single-user-sample.ts`]: "export const SINGLE_USER_SAMPLE = 1;\n",
    [`${pkg}/src/${feature}/single-user-consumer.ts`]:
      'import { SINGLE_USER_SAMPLE } from "../shared/single-user-sample.ts";\n\nexport const SINGLE_USER_DOUBLE = SINGLE_USER_SAMPLE * 2;\n',
  };
}

interface ViolationReport {
  readonly failed: boolean;
  readonly output: string;
  readonly batchWordLines: readonly string[];
  readonly singleUserSharedLines: readonly string[];
}

async function checkWithViolations(pkg: string, feature: string): Promise<ViolationReport> {
  const { repo, sandbox } = await makeRepoCopy();
  await writeFiles(repo, violations(pkg, feature));
  const { failed, output } = await runChecks(repo, sandbox);
  const sharedLines = linesMentioning(output, `${pkg}/src/shared/single-user-sample.ts`);
  return {
    failed,
    output,
    batchWordLines: linesMentioning(output, `${pkg}/src/${feature}/segment9-x.ts`),
    singleUserSharedLines: sharedLines.filter((line) => line.includes(feature)),
  };
}

// leak-scan 的功能文件夹由工人按内容定：取 src/ 下第一个功能文件夹；还没分文件夹时用词表里的 front-gate。
async function firstFeatureDir(pkg: string): Promise<string> {
  const src = join(REPO_ROOT, pkg, "src");
  const dirs = (await readdir(src, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && !["shared", "testing", "node_modules"].includes(entry.name))
    .map((entry) => entry.name)
    .sort();
  return dirs[0] ?? "front-gate";
}

it("第 4 条：packages/ 下每个包都登记在 tools/layout/opened-blocks.ts 的已打开块清单里", async () => {
  const anchor = await findListAnchor(REPO_ROOT);
  expect(relative(REPO_ROOT, anchor.file)).toBe("tools/layout/opened-blocks.ts");
  const packages = await workspaceDirs("packages");
  expect(packages.filter((pkg) => !isListed(anchor, pkg)), "这些包还没打开").toEqual([]);
});

it("第 4 条：packages/ 下每个包都真的在查——各放一个 src/sample-utils.ts，每个包的都被报出来", async () => {
  const { repo, sandbox } = await makeRepoCopy();
  const packages = await workspaceDirs("packages");
  await writeFiles(repo, Object.fromEntries(packages.map((pkg) => [`${pkg}/src/sample-utils.ts`, MOD])));
  const result = await runChecks(repo, sandbox);
  expect(result.failed, result.output).toBe(true);
  const unreported = packages.filter((pkg) => linesMentioning(result.output, `${pkg}/src/sample-utils`).length === 0);
  expect(unreported, `这些包放了违规文件却没报：\n${result.output}`).toEqual([]);
});

it("第 4 条：packages/ 下所有包都打开时，整仓 check:layout 和 check:deps 零报错", async () => {
  const { repo, sandbox } = await makeRepoCopy();
  await openBlocks(repo, await workspaceDirs("packages"));
  const result = await runChecks(repo, sandbox);
  expect(result.failed, result.output).toBe(false);
});

it("第 4 条：contract 里故意违反一次——api-definition/segment9-x.ts、只被 api-definition 一个功能引的 shared/ 文件，各被报出、检查变红", async () => {
  const report = await checkWithViolations("packages/contract", "api-definition");
  expect(report.failed, report.output).toBe(true);
  expect(report.batchWordLines, report.output).not.toEqual([]);
  expect(report.singleUserSharedLines, report.output).not.toEqual([]);
});

it("第 4 条：leak-scan 里故意违反一次——功能文件夹里的 segment9-x.ts、只被这一个功能引的 shared/ 文件，各被报出、检查变红", async () => {
  const report = await checkWithViolations("packages/leak-scan", await firstFeatureDir("packages/leak-scan"));
  expect(report.failed, report.output).toBe(true);
  expect(report.batchWordLines, report.output).not.toEqual([]);
  expect(report.singleUserSharedLines, report.output).not.toEqual([]);
});
