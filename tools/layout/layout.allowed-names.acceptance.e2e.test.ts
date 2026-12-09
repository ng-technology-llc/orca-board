// #195 验收预写：第 3 条不误拦。在小的临时 git 仓库里（根配置 + tools/ + 真的 packages/host-runtime + 其余工作区包的空壳）
// 放进项目自己的正式用语起名的文件，跑 check:layout 和 check:deps 两个脚本（不经 pnpm，直接执行脚本那一行），必须照样绿。
// 看板和单功能包本单不打开：测试里照 host-runtime 那行在清单里加一行打开它们，并放一个必红的文件证明真的在查。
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

const SRC = "packages/host-runtime/src";
const MOD = "export const VALUE = 1;\n";
const TEST = 'import { expect, it } from "vitest";\n\nit("works", () => {\n  expect(1).toBe(1);\n});\n';

const ALLOWED: readonly { readonly name: string; readonly files: Readonly<Record<string, string>> }[] = [
  {
    name: "第 3 条：修 bug 回归检查的 bug-regression.ts 不误拦",
    files: { [`${SRC}/config/bug-regression.ts`]: MOD },
  },
  {
    name: "第 3 条：角色名作名字的 verifier.test.ts（旁边有 verifier.ts）不误拦",
    files: {
      [`${SRC}/config/verifier.ts`]: "export function verify(): boolean {\n  return true;\n}\n",
      [`${SRC}/config/verifier.test.ts`]: 'import { expect, it } from "vitest";\nimport { verify } from "./verifier.ts";\n\nit("verifies", () => {\n  expect(verify()).toBe(true);\n});\n',
    },
  },
  {
    name: "第 3 条：角色名作名字的 audit-log.ts 不误拦",
    files: { [`${SRC}/config/audit-log.ts`]: MOD },
  },
  {
    name: "第 3 条：不带数字的 segment-scanner.ts 不误拦",
    files: { [`${SRC}/config/segment-scanner.ts`]: MOD },
  },
  {
    name: "第 3 条（12-08 组长改）：紧挨 port.ts 的 port.acceptance.test.ts 算测试紧挨被测文件，不误拦",
    files: { [`${SRC}/config/port.acceptance.test.ts`]: TEST },
  },
  {
    name: "第 3 条（12-08 组长改）：紧挨 port.ts 的 port.acceptance.e2e.test.ts 算测试紧挨被测文件，不误拦",
    files: { [`${SRC}/config/port.acceptance.e2e.test.ts`]: TEST },
  },
];

it.each(ALLOWED)("$name", async ({ files }) => {
  const { repo, sandbox } = await makeSmallRepo();
  await writeFiles(repo, files);
  const result = await runChecks(repo, sandbox);
  expect(result.failed, result.output).toBe(false);
});

it("第 3 条：看板的 QuestionCard.tsx 和 QuestionCard.empty-state.test.tsx 不误拦（测试里打开看板块）", async () => {
  const { repo, sandbox } = await makeSmallRepo();
  await openBlock(repo, "apps/board");
  await writeFiles(repo, {
    "apps/board/src/questions/QuestionCard.tsx": 'export function QuestionCard(): string {\n  return "card";\n}\n',
    "apps/board/src/questions/QuestionCard.empty-state.test.tsx":
      'import { expect, it } from "vitest";\nimport { QuestionCard } from "./QuestionCard.tsx";\n\nit("shows the empty state", () => {\n  expect(QuestionCard()).toBe("card");\n});\n',
    "apps/board/src/questions/question-utils.ts": MOD,
  });
  const result = await runChecks(repo, sandbox);
  expect(result.output, "看板块已打开：同目录的 question-utils.ts 必须被报出，证明看板真的在查").toContain("question-utils");
  expect(linesMentioning(result.output, "QuestionCard")).toEqual([]);
});

it("第 3 条：登记为单功能包的 packages/charters，src/ 下紧挨被测文件的测试不误拦（测试里打开 charters 块）", async () => {
  const { repo, sandbox } = await makeSmallRepo();
  await openBlock(repo, "packages/charters");
  await writeFiles(repo, {
    "packages/charters/src/charter-text.ts": "export function charterText(): string {\n  return \"text\";\n}\n",
    "packages/charters/src/charter-text.test.ts":
      'import { expect, it } from "vitest";\nimport { charterText } from "./charter-text.ts";\n\nit("renders", () => {\n  expect(charterText()).toBe("text");\n});\n',
    "packages/charters/src/charter-utils.ts": MOD,
  });
  const result = await runChecks(repo, sandbox);
  expect(result.output, "charters 块已打开：同目录的 charter-utils.ts 必须被报出，证明 charters 真的在查").toContain("charter-utils");
  expect(linesMentioning(result.output, "charter-text")).toEqual([]);
});
