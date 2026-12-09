// #195 验收预写：第 4 条（12-08 组长改：只剩 testing/ 和 hub/sim/，acceptance/ 不再当测试目录）。
// 依赖检查：在小的临时 git 仓库里（根配置 + tools/ + 真的 packages/host-runtime + 其余工作区包的空壳）跑 check:deps（不经 pnpm）。
// 覆盖率：用本仓库的 vitest.config.ts、以一个只放几份源文件的临时目录为根跑覆盖率，看报告里有没有这些文件。
// 发版打包：造一个小的发版用仓库（根上的 package.json、pnpm-workspace.yaml、pnpm-lock.yaml，各工作区包真的 package.json，
// 真的 packages/host-runtime，其余包只放打包要求的入口空壳），用发版打包入口 prepareStagedReleaseApp 打包，看打出来的目录里有没有它们。
import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { prepareStagedReleaseApp } from "../release/packaging/staging.ts";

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
async function runChecks(repo: string, sandbox: string, names: readonly string[] = CHECK_SCRIPTS): Promise<{ failed: boolean; output: string }> {
  await runCommand("git", ["add", "-A"], repo, process.env);
  const { scripts } = parseJson(await readFile(join(repo, "package.json"), "utf8"), PackageScriptsSchema);
  let failed = false;
  let output = "";
  for (const name of names) {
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

const SRC = "packages/host-runtime/src";

interface SourceFile {
  readonly path: string;
  readonly text: string;
}

interface TestDirCase {
  readonly dir: string;
  readonly fixture: SourceFile;
  readonly testImporter: SourceFile;
  readonly prodImporter: SourceFile;
}

const TEST_DIR_CASES: readonly TestDirCase[] = [
  {
    dir: "testing/",
    fixture: { path: `${SRC}/testing/fake-env.ts`, text: 'export const FAKE_ENV = { ORCA_PORT: "1" };\n' },
    testImporter: {
      path: `${SRC}/env/subprocess-env.fake-env.test.ts`,
      text: 'import { FAKE_ENV } from "../testing/fake-env.ts";\n\nexport const USED = FAKE_ENV;\n',
    },
    prodImporter: {
      path: `${SRC}/env/env-probe.ts`,
      text: 'import { FAKE_ENV } from "../testing/fake-env.ts";\n\nexport const PROBE = FAKE_ENV;\n',
    },
  },
  {
    dir: "hub/sim/",
    fixture: { path: "apps/server/src/service/hub/sim/sim-clock.ts", text: "export const SIM_CLOCK = { now: 0 };\n" },
    testImporter: {
      path: "apps/server/src/service/hub/hub-core.sim-clock.test.ts",
      text: 'import { SIM_CLOCK } from "./sim/sim-clock.ts";\n\nexport const USED = SIM_CLOCK;\n',
    },
    prodImporter: {
      path: "apps/server/src/service/hub/hub-sim-probe.ts",
      text: 'import { SIM_CLOCK } from "./sim/sim-clock.ts";\n\nexport const PROBE = SIM_CLOCK;\n',
    },
  },
];

it.each(TEST_DIR_CASES)("第 4 条：正式代码引 $dir 里的文件，依赖检查变红（测试文件引它照样绿）", async (c) => {
  const { repo, sandbox } = await makeSmallRepo();
  await writeFiles(repo, { [c.fixture.path]: c.fixture.text, [c.testImporter.path]: c.testImporter.text });
  const testOnly = await runChecks(repo, sandbox, ["check:deps"]);
  expect(testOnly.failed, testOnly.output).toBe(false);
  await writeFiles(repo, { [c.prodImporter.path]: c.prodImporter.text });
  const withProd = await runChecks(repo, sandbox, ["check:deps"]);
  expect(withProd.failed, withProd.output).toBe(true);
  expect(withProd.output).toContain(c.prodImporter.path);
});

const CoverageSummarySchema = z.record(z.string(), z.unknown());

it.each(TEST_DIR_CASES)("第 4 条：覆盖率不算 $dir 里的文件（同包的正式文件照算）", async (c) => {
  const work = await mkdtemp(WORK_PREFIX);
  workDirs.push(work);
  const root = join(work, "coverage-root");
  const reports = join(work, "coverage-report");
  const normal = `${SRC}/config/port.ts`;
  await writeFiles(root, { [normal]: "export const PORT_FLOOR = 1024;\n", [c.fixture.path]: c.fixture.text });
  const args = ["run", "--config", join(REPO_ROOT, "vitest.config.ts"), "--root", root, "--passWithNoTests", "--coverage",
    "--coverage.reporter=json-summary", `--coverage.reportsDirectory=${reports}`];
  const result = await runCommand(join(REPO_ROOT, "node_modules", ".bin", "vitest"), args, root, checkEnv(REPO_ROOT, work));
  expect(result.code, result.output).toBe(0);
  const summary = parseJson(await readFile(join(reports, "coverage-summary.json"), "utf8"), CoverageSummarySchema);
  const counted = Object.keys(summary).map((key) => relative(root, key));
  expect(counted).toContain(normal);
  expect(counted).not.toContain(c.fixture.path);
});

async function makeReleaseRepo(repo: string, extraFiles: Readonly<Record<string, string>>): Promise<void> {
  const dirs = await workspaceDirs();
  const rootFiles = ["package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml"];
  await copyFromRepo(repo, [...rootFiles, ...dirs.map((dir) => `${dir}/package.json`), ...(await trackedFiles("packages/host-runtime"))]);
  const stubs = Object.fromEntries(dirs.filter((dir) => dir !== "packages/host-runtime").map((dir) => [`${dir}/src/index.ts`, "export {};\n"]));
  await writeFiles(repo, {
    ...stubs,
    "apps/cli/src/bin.ts": "export {};\n",
    "apps/board/index.html": '<!doctype html>\n<html>\n  <body>\n    <script type="module" src="/src/index.ts"></script>\n  </body>\n</html>\n',
    ...extraFiles,
  });
}

async function stagedFiles(root: string, rel = ""): Promise<string[]> {
  const entries = await readdir(join(root, rel), { withFileTypes: true });
  const nested = await Promise.all(entries.filter((entry) => entry.name !== "node_modules").map(async (entry) => {
    const child = rel.length === 0 ? entry.name : `${rel}/${entry.name}`;
    return entry.isDirectory() ? stagedFiles(root, child) : [child];
  }));
  return nested.flat();
}

it.each(TEST_DIR_CASES)("第 4 条：发版打包不带 $dir 里的文件（旁边的正式文件照带）", async (c) => {
  const work = await mkdtemp(WORK_PREFIX);
  workDirs.push(work);
  const repo = join(work, "release-repo");
  await makeReleaseRepo(repo, { [c.fixture.path]: c.fixture.text, [c.prodImporter.path]: "export const REAL = 1;\n" });
  const publicKeyPath = join(work, "release-signing.pub.pem");
  await writeFile(publicKeyPath, generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }));
  const stagingAppDir = join(work, "app");
  await prepareStagedReleaseApp({ repoRoot: repo, stagingAppDir, publicKeyPath });
  const staged = await stagedFiles(stagingAppDir);
  expect(staged).toContain(c.prodImporter.path);
  expect(staged).not.toContain(c.fixture.path);
});
