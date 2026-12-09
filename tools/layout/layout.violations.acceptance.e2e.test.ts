// #195 验收预写：第 2 条。在小的临时 git 仓库里（根配置 + tools/ + 真的 packages/host-runtime + 其余工作区包的空壳），
// 往 host-runtime 里故意放一处违规，跑 check:layout 和 check:deps 两个脚本（不经 pnpm，直接执行脚本那一行），
// 断言变红，且报错里在出事路径附近写明移到哪、改成什么名（按关键字判，不绑原文）。
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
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

// 出事路径所在的行和紧跟的 3 行：报错里「移到哪、改成什么名」应写在这附近。
function excerptAround(output: string, needle: string): string {
  const lines = output.split("\n");
  return lines.flatMap((line, idx) => (line.includes(needle) ? lines.slice(idx, idx + 4) : [])).join("\n");
}

const SRC = "packages/host-runtime/src";
const MOD = "export const VALUE = 1;\n";
const TEST = 'import { expect, it } from "vitest";\n\nit("works", () => {\n  expect(1).toBe(1);\n});\n';
// 「移进哪个功能文件夹」：写出词表里的功能名、占位写法（如 src/<功能>/），或指向 tools/layout/ 下的词表/登记处。
const FEATURE_HINT = /tools\/layout\/|<[^>\s]+>|\b(?:agents|config|conversation|credentials|env|pairing|paths|questions|shared|terminals)\b/u;

interface ViolationCase {
  readonly name: string;
  readonly files: Readonly<Record<string, string>>;
  readonly removeDir?: string;
  readonly needle: string;
  readonly hint: RegExp;
}

const PART_FILES = Object.fromEntries("abcdefghijkl".split("").map((letter) => [`${SRC}/paths/part-${letter}.ts`, MOD]));

const VIOLATIONS: readonly ViolationCase[] = [
  {
    name: "第 2 条（按功能分）：src/ 下不在词表的文件夹 frobnicate/ 变红，报错指明改成词表里的功能名",
    files: { [`${SRC}/frobnicate/frob.ts`]: MOD },
    needle: "frobnicate",
    hint: FEATURE_HINT,
  },
  {
    name: "第 2 条（按功能分）：技术分类文件夹 components/ 变红，报错指明移进哪个功能文件夹",
    files: { [`${SRC}/components/port-view.ts`]: MOD },
    needle: "src/components",
    hint: FEATURE_HINT,
  },
  {
    name: "第 2 条（按功能分，12-08 组长改）：acceptance/ 不在词表、不放行，照样报按功能分的错",
    files: { [`${SRC}/acceptance/port.e2e.test.ts`]: TEST },
    needle: "src/acceptance",
    hint: /\.acceptance\.|tools\/layout\/|<[^>\s]+>|\b(?:config|credentials|env|paths)\b/u,
  },
  {
    name: "第 2 条（起名）：foo-utils.ts 变红，报错给出新名字 foo.ts",
    files: { [`${SRC}/config/foo-utils.ts`]: MOD },
    needle: "foo-utils",
    hint: /(?<![\w.-])foo(?:-<[^>]+>)?\.ts/u,
  },
  {
    name: "第 2 条（起名）：segment3-layout.ts 变红，报错给出新名字 layout.ts",
    files: { [`${SRC}/paths/segment3-layout.ts`]: MOD },
    needle: "segment3-layout",
    hint: /(?<![\w.-])layout\.ts/u,
  },
  {
    name: "第 2 条（起名）：port-regressions.test.ts 变红，报错给出 port.test.ts",
    files: { [`${SRC}/config/port-regressions.test.ts`]: TEST },
    needle: "port-regressions",
    hint: /(?<![\w.-])port\.test\.ts/u,
  },
  {
    name: "第 2 条（起名）：port-review.test.ts 变红，报错给出 port.test.ts",
    files: { [`${SRC}/config/port-review.test.ts`]: TEST },
    needle: "port-review",
    hint: /(?<![\w.-])port\.test\.ts/u,
  },
  {
    name: "第 2 条（起名）：port-audit.e2e.test.ts 变红，报错给出 port.e2e.test.ts",
    files: { [`${SRC}/config/port-audit.e2e.test.ts`]: TEST },
    needle: "port-audit",
    hint: /(?<![\w.-])port\.e2e\.test\.ts/u,
  },
  {
    name: "第 2 条（平铺上限）：一个文件夹里 13 个非测试文件变红，报错写明上限 12",
    files: PART_FILES,
    needle: "src/paths",
    hint: /\b12\b/u,
  },
  {
    name: "第 2 条（平铺上限）：有子文件夹的 src/ 根上散放没登记的文件变红，报错指明移进功能文件夹",
    files: { [`${SRC}/runtime-version.ts`]: MOD },
    needle: "runtime-version",
    hint: FEATURE_HINT,
  },
  {
    name: "第 2 条（测试放哪）：没有同名被测文件的 orphan.test.ts 变红，报错指明改名或移到哪",
    files: { [`${SRC}/config/orphan.test.ts`]: TEST },
    needle: "orphan.test.ts",
    hint: /(?<![\w.-])config(?:\.[\w-]+)*\.test\.ts|(?<![\w.-])orphan\.ts|testing\//u,
  },
  {
    name: "第 2 条（测试放哪）：src/ 根上的 index.test.ts 变红，报错指明移到哪",
    files: { [`${SRC}/index.test.ts`]: TEST },
    needle: "src/index.test.ts",
    hint: /testing\/|tools\/layout\/|<[^>\s]+>|\b(?:config|credentials|env|paths)\b/u,
  },
  {
    name: "第 2 条（不放分散说明）：包里的 README.md 变红，报错指明说明该放哪",
    files: { "packages/host-runtime/README.md": "# host-runtime\n" },
    needle: "host-runtime/README.md",
    hint: /docs\/(?!adr\/0012)|GLOSSARY/u,
  },
  {
    name: "第 2 条（按功能分）：功能文件夹里只转手的 index.ts 变红，报错指明直接从哪引或删掉",
    files: { [`${SRC}/config/index.ts`]: 'export { isValidPortNumber } from "./port.ts";\n' },
    needle: "config/index.ts",
    hint: /(?<![\w.-])port\.ts|src\/index\.ts|删|remove|delete/iu,
  },
  {
    name: "第 2 条（shared）：shared/ 里的文件引了功能文件夹 config/ 变红",
    files: {
      [`${SRC}/shared/clock.ts`]: 'import { isValidPortNumber } from "../config/port.ts";\n\nexport const CLOCK_PORT_OK = isValidPortNumber;\n',
      [`${SRC}/env/env-clock.ts`]: 'import { CLOCK_PORT_OK } from "../shared/clock.ts";\n\nexport const ENV_CLOCK = CLOCK_PORT_OK;\n',
      [`${SRC}/paths/paths-clock.ts`]: 'import { CLOCK_PORT_OK } from "../shared/clock.ts";\n\nexport const PATHS_CLOCK = CLOCK_PORT_OK;\n',
    },
    needle: "shared/clock",
    hint: /config/u,
  },
  {
    name: "第 2 条（shared）：shared/ 里只被 credentials 一个功能引的文件变红，报错指明移到 credentials",
    files: {
      [`${SRC}/shared/clock.ts`]: "export const CLOCK_START = 0;\n",
      [`${SRC}/credentials/credential-clock.ts`]: 'import { CLOCK_START } from "../shared/clock.ts";\n\nexport const CREDENTIAL_CLOCK = CLOCK_START;\n',
    },
    needle: "shared/clock",
    hint: /credentials/u,
  },
  {
    name: "第 2 条（按功能分）：包的 src/ 下不分功能文件夹、平铺几个文件变红，报错指明分功能或去哪登记单功能包",
    removeDir: SRC,
    files: {
      [`${SRC}/index.ts`]: 'export { PORT_FLOOR } from "./port.ts";\n',
      [`${SRC}/port.ts`]: "export const PORT_FLOOR = 1024;\n",
      [`${SRC}/locations.ts`]: MOD,
      [`${SRC}/scrub.ts`]: MOD,
    },
    needle: "host-runtime/src",
    hint: FEATURE_HINT,
  },
];

it.each(VIOLATIONS)("$name", async ({ files, removeDir, needle, hint }) => {
  const { repo, sandbox } = await makeSmallRepo();
  if (removeDir !== undefined) await rm(join(repo, removeDir), { recursive: true, force: true });
  await writeFiles(repo, files);
  const result = await runChecks(repo, sandbox);
  expect(result.failed, result.output).toBe(true);
  expect(result.output).toContain(needle);
  expect(excerptAround(result.output, needle), result.output).toMatch(hint);
});
