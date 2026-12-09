// #257 验收预写：标准 1。测试运行器隔离的 setupFiles 不加载接口包和 zod。
// 起一个只做 setupFiles 的 node 子进程：先读仓库的 vitest.config.ts，拿到 setupFiles（顶层和各 project 的），再按顺序 import 它们；
// 子进程一开头就用 module.registerHooks 记下每次解析、加载的模块。断言加载过的模块里没有 @orca-board/contract、zod、@orpc/*，
// 按模块所在包 package.json 的 name 认（不按路径猜）；同时核对记录真的记到了 setup（setup 文件本身在 setup 阶段加载过，
// 隔离标记是 setup 设上的），免得空过。
// 子进程用原生 node 去类型加载 TypeScript；仓库开了 verbatimModuleSyntax，import 留不留跟 vitest 转译后一样。
// 读配置那一步也在同一个子进程里（会先加载 vitest/config 等），那一步要是就加载了上面几个包，也算不过（没法判 setup）。
// 安全：子进程环境从零拼，HOME、XDG 目录、TMPDIR 都在 mkdtemp 建的临时目录；测试超时或被取消时用测试上下文的 signal 直接杀掉子进程；
// 删目录只删 mkdtemp 返回、前缀核对过的路径。
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const MARKER = "ORCA_ISOLATED_RUN";
const WORK_PREFIX = "orca-257-setup-imports-";
const RECORD_ENV = "ORCA_257_RECORD_OUT";
const RESULT_ENV = "ORCA_257_RESULT_OUT";
const PHASE_KEY = "orca-board.acceptance-257.phase";

/** 标准 1 点名的包。 */
function isForbiddenPackage(name: string): boolean {
  return name === "@orca-board/contract" || name === "zod" || name.startsWith("@orpc/");
}

// ---- 子进程里的两段代码 ----

/** 用 --import 先加载：记下每次解析（谁引了什么、解析到哪）和加载（哪个 URL），进程退出时写出。 */
const RECORDER_SOURCE = [
  'import { registerHooks } from "node:module";',
  'import { writeFileSync } from "node:fs";',
  `const PHASE = Symbol.for(${JSON.stringify(PHASE_KEY)});`,
  'globalThis[PHASE] = "start";',
  "const records = [];",
  "registerHooks({",
  "  resolve(specifier, context, nextResolve) {",
  "    const result = nextResolve(specifier, context);",
  '    records.push({ kind: "resolve", phase: globalThis[PHASE], specifier, url: result.url, parent: context.parentURL ?? null });',
  "    return result;",
  "  },",
  "  load(url, context, nextLoad) {",
  '    records.push({ kind: "load", phase: globalThis[PHASE], url });',
  "    return nextLoad(url, context);",
  "  },",
  "});",
  `process.once("exit", () => { writeFileSync(process.env[${JSON.stringify(RECORD_ENV)}], JSON.stringify(records)); });`,
  "",
].join("\n");

/** 主模块：读 vitest 配置拿 setupFiles（config 阶段），清掉隔离标记，再按顺序 import（setup 阶段）。 */
function driverSource(): string {
  return [
    'import { writeFileSync } from "node:fs";',
    'import { isAbsolute, resolve } from "node:path";',
    'import { pathToFileURL } from "node:url";',
    `const REPO = ${JSON.stringify(REPO)};`,
    `const PHASE = Symbol.for(${JSON.stringify(PHASE_KEY)});`,
    'globalThis[PHASE] = "config";',
    'const loaded = (await import(pathToFileURL(resolve(REPO, "vitest.config.ts")).href)).default;',
    'const config = typeof loaded === "function" ? await loaded({ command: "serve", mode: "test" }) : loaded;',
    "const list = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);",
    "const projects = (config.test?.projects ?? []).filter((p) => typeof p === 'object' && p !== null);",
    "const files = [...list(config.test?.setupFiles), ...projects.flatMap((p) => list(p.test?.setupFiles))]",
    "  .map((p) => (isAbsolute(p) ? p : resolve(REPO, p)));",
    "const setupFiles = [...new Set(files)];",
    `delete process.env[${JSON.stringify(MARKER)}];`,
    'globalThis[PHASE] = "setup";',
    "for (const file of setupFiles) await import(pathToFileURL(file).href);",
    `const marker = process.env[${JSON.stringify(MARKER)}] ?? null;`,
    `writeFileSync(process.env[${JSON.stringify(RESULT_ENV)}], JSON.stringify({ setupFiles, marker }));`,
    "",
  ].join("\n");
}

// ---- 跑子进程 ----

const RecordSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("resolve"), phase: z.string(), specifier: z.string(), url: z.string(), parent: z.string().nullable() }),
  z.object({ kind: z.literal("load"), phase: z.string(), url: z.string() }),
]);
type ModuleRecord = z.infer<typeof RecordSchema>;
const ResultSchema = z.object({ setupFiles: z.array(z.string()), marker: z.string().nullable() });

interface ChildRun {
  readonly code: number | null;
  readonly output: string;
  readonly records: readonly ModuleRecord[];
  readonly result: z.infer<typeof ResultSchema> | null;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function runSetupOnlyChild(signal: AbortSignal): Promise<ChildRun> {
  const root = await mkdtemp(join(tmpdir(), WORK_PREFIX));
  cleanups.push(async () => {
    if (isAbsolute(root) && basename(root).startsWith(WORK_PREFIX)) await rm(root, { recursive: true, force: true });
  });
  const d = (...parts: string[]): string => join(root, ...parts);
  for (const dir of ["home", "xdg/config", "xdg/data", "xdg/state", "xdg/cache", "run", "tmp"]) {
    await mkdir(d(dir), { recursive: true, mode: 0o700 });
  }
  await writeFile(d("recorder.mjs"), RECORDER_SOURCE, "utf8");
  await writeFile(d("driver.mjs"), driverSource(), "utf8");
  const env: Record<string, string> = {
    PATH: process.env["PATH"] ?? "/usr/bin:/bin",
    HOME: d("home"),
    XDG_CONFIG_HOME: d("xdg/config"),
    XDG_DATA_HOME: d("xdg/data"),
    XDG_STATE_HOME: d("xdg/state"),
    XDG_CACHE_HOME: d("xdg/cache"),
    XDG_RUNTIME_DIR: d("run"),
    TMPDIR: d("tmp"),
    NO_COLOR: "1",
    [RECORD_ENV]: d("records.json"),
    [RESULT_ENV]: d("result.json"),
  };
  const { code, output } = await new Promise<Pick<ChildRun, "code" | "output">>((done, fail) => {
    const child = spawn(process.execPath, ["--import", pathToFileURL(d("recorder.mjs")).href, d("driver.mjs")], {
      cwd: REPO,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      signal,
      killSignal: "SIGKILL",
    });
    let text = "";
    child.stdout.on("data", (c: Buffer) => { text += c.toString("utf8"); });
    child.stderr.on("data", (c: Buffer) => { text += c.toString("utf8"); });
    child.once("error", fail);
    child.once("close", (exitCode) => { done({ code: exitCode, output: text }); });
  });
  const records = existsSync(d("records.json")) ? parseJson(await readFile(d("records.json"), "utf8"), z.array(RecordSchema)) : [];
  const result = existsSync(d("result.json")) ? parseJson(await readFile(d("result.json"), "utf8"), ResultSchema) : null;
  return { code, output, records, result };
}

// ---- 模块归哪个包 ----

const PackageJsonSchema = z.looseObject({ name: z.string().optional() });
const packageNameCache = new Map<string, string | null>();

/** 往上找第一个带 name 的 package.json（zod 这类包的子目录里有不带 name 的 package.json）。 */
function packageNameOfDir(dir: string): string | null {
  const cached = packageNameCache.get(dir);
  if (cached !== undefined) return cached;
  const pkgFile = join(dir, "package.json");
  let name: string | null = null;
  if (existsSync(pkgFile)) name = parseJson(readFileSync(pkgFile, "utf8"), PackageJsonSchema).name ?? null;
  if (name === null && dirname(dir) !== dir) name = packageNameOfDir(dirname(dir));
  packageNameCache.set(dir, name);
  return name;
}

function packageNameOfUrl(url: string | null): string | null {
  if (url?.startsWith("file:") !== true) return null;
  return packageNameOfDir(dirname(fileURLToPath(url)));
}

function shown(url: string | null): string {
  if (url?.startsWith("file:") !== true) return String(url);
  const path = fileURLToPath(url);
  const rel = relative(REPO, path);
  return rel.startsWith("..") ? path : rel;
}

/** 加载过的被点名的包（带阶段），以及每个被点名的包是从哪个别的包的文件引进来的。 */
function forbiddenLoads(records: readonly ModuleRecord[]): { loaded: string[]; enteredFrom: string[] } {
  const loaded = new Set<string>();
  const enteredFrom = new Set<string>();
  for (const record of records) {
    const pkg = packageNameOfUrl(record.url);
    if (pkg === null || !isForbiddenPackage(pkg)) continue;
    if (record.kind === "load") {
      loaded.add(`${pkg}（${record.phase} 阶段）`);
      continue;
    }
    const parentPkg = packageNameOfUrl(record.parent);
    if (parentPkg === null || !isForbiddenPackage(parentPkg)) {
      enteredFrom.add(`${pkg} ← ${shown(record.parent)}（import "${record.specifier}"，${record.phase} 阶段）`);
    }
  }
  return { loaded: [...loaded].sort(), enteredFrom: [...enteredFrom].sort() };
}

it("#257 1 只做 setupFiles 的子进程里，加载过的模块没有 @orca-board/contract、zod、@orpc/*", async ({ signal }) => {
  const run = await runSetupOnlyChild(signal);
  expect({ code: run.code, wroteResult: run.result !== null }, run.output).toEqual({ code: 0, wroteResult: true });
  const setupFiles = run.result?.setupFiles ?? [];
  expect(setupFiles.length, "vitest.config.ts 里没读到 setupFiles").toBeGreaterThan(0);
  // 记录真记到了 setup：每个 setup 文件都在 setup 阶段加载过；隔离标记是 setup 设上的（子进程开 setup 前清掉了）。
  const setupPhaseLoads = new Set(run.records.filter((r) => r.kind === "load" && r.phase === "setup").map((r) => r.url));
  expect(setupFiles.filter((file) => !setupPhaseLoads.has(pathToFileURL(file).href)).map((file) => relative(REPO, file))).toEqual([]);
  expect(run.result?.marker ?? "", `setup 跑完 ${MARKER} 应已设上`).not.toBe("");
  expect(forbiddenLoads(run.records)).toEqual({ loaded: [], enteredFrom: [] });
});
