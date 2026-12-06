import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJson } from "@orca-board/contract";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEPCRUISE_BIN = join(REPO_ROOT, "node_modules", ".bin", "depcruise");
const DEPCRUISE_CONFIG = join(REPO_ROOT, ".dependency-cruiser.mjs");

const DepCruiseViolationSchema = z.object({
  from: z.string(),
  to: z.string(),
  rule: z.object({
    name: z.string(),
    severity: z.enum(["error", "warn", "info", "ignore"]),
  }),
  comment: z.string().optional(),
});

const DepCruiseJsonOutputSchema = z.object({
  summary: z.object({
    violations: z.array(DepCruiseViolationSchema),
    error: z.number().int().nonnegative(),
  }),
});

type DepCruiseJsonOutput = z.infer<typeof DepCruiseJsonOutputSchema>;

interface CommandOutput {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runDepCruise(
  cwd: string,
  targets: readonly string[],
  outputType: "json" | "err-long" = "json",
): Promise<CommandOutput> {
  return new Promise<CommandOutput>((resolvePromise, rejectPromise) => {
    execFile(
      DEPCRUISE_BIN,
      [
        "--config",
        DEPCRUISE_CONFIG,
        "--output-type",
        outputType,
        ...targets,
      ],
      { cwd, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error === null) {
          resolvePromise({ exitCode: 0, stdout, stderr });
          return;
        }
        const code =
          "code" in error && typeof error.code === "number" ? error.code : null;
        if (code === null) {
          rejectPromise(new Error(error.message, { cause: error }));
          return;
        }
        resolvePromise({ exitCode: code, stdout, stderr });
      },
    );
  });
}

async function createTempWorkspace(
  files: Readonly<Record<string, string>>,
): Promise<string> {
  const tempDir = await mkdtemp(join(tmpdir(), "orca-deps-test-"));

  const workspacePackages = [
    ["apps/board", "@orca-board/board"],
    ["apps/cli", "@orca-board/cli"],
    ["apps/server", "@orca-board/server"],
    ["packages/charters", "@orca-board/charters"],
    ["packages/contract", "@orca-board/contract"],
    ["packages/i18n", "@orca-board/i18n"],
  ] as const;

  await writeFile(
    join(tempDir, "package.json"),
    JSON.stringify({ name: "fixture-root", private: true, type: "module" }),
  );
  await writeFile(
    join(tempDir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        module: "nodenext",
        target: "es2024",
        strict: true,
        noEmit: true,
      },
      include: ["apps/**/*.ts", "packages/**/*.ts", "tools/**/*.ts"],
    }),
  );

  const scopeDir = join(tempDir, "node_modules", "@orca-board");
  await mkdir(scopeDir, { recursive: true });

  for (const [relDir, pkgName] of workspacePackages) {
    const absPkgDir = join(tempDir, relDir);
    await mkdir(join(absPkgDir, "src"), { recursive: true });
    await writeFile(
      join(absPkgDir, "package.json"),
      JSON.stringify({
        name: pkgName,
        private: true,
        type: "module",
        exports: { ".": "./src/index.ts" },
      }),
    );
    await writeFile(join(absPkgDir, "src", "index.ts"), "export {};\n");
    const shortName = pkgName.slice("@orca-board/".length);
    await symlink(absPkgDir, join(scopeDir, shortName), "dir");
  }

  await mkdir(join(tempDir, "tools"), { recursive: true });

  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(tempDir, relPath);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content);
  }

  return tempDir;
}

async function cruiseTempWorkspace(
  files: Readonly<Record<string, string>>,
  targets: readonly string[] = ["apps", "packages", "tools"],
): Promise<{
  readonly exitCode: number;
  readonly json: DepCruiseJsonOutput;
  readonly errLongOutput: string;
}> {
  const tempDir = await createTempWorkspace(files);
  try {
    const jsonRun = await runDepCruise(tempDir, targets, "json");
    const json = parseJson(jsonRun.stdout, DepCruiseJsonOutputSchema);
    const errLongRun = await runDepCruise(tempDir, targets, "err-long");
    return {
      exitCode: errLongRun.exitCode,
      json,
      errLongOutput: `${errLongRun.stdout}\n${errLongRun.stderr}`,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

function typecheckVirtualFiles(
  tsconfigPath: string,
  virtualFiles: ReadonlyMap<string, string>,
): readonly ts.Diagnostic[] {
  const configFile = ts.readConfigFile(tsconfigPath, (path) =>
    ts.sys.readFile(path),
  );
  if (configFile.error !== undefined) {
    throw new Error(
      ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"),
    );
  }
  const parsed = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    dirname(tsconfigPath),
  );
  const host = ts.createCompilerHost(parsed.options);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  const originalFileExists = host.fileExists.bind(host);

  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    const content = virtualFiles.get(fileName);
    if (content !== undefined) {
      return ts.createSourceFile(fileName, content, languageVersion);
    }
    return originalGetSourceFile(fileName, languageVersion, ...rest);
  };
  host.fileExists = (fileName) =>
    virtualFiles.has(fileName) || originalFileExists(fileName);

  const rootNames = [...parsed.fileNames, ...virtualFiles.keys()];
  const program = ts.createProgram(rootNames, parsed.options, host);
  return ts
    .getPreEmitDiagnostics(program)
    .filter(
      (diag) =>
        diag.file !== undefined && virtualFiles.has(diag.file.fileName),
    );
}

describe("dependency-cruiser 边界与分层规则", () => {
  it("真实仓库全仓扫描零报错", async () => {
    const jsonRun = await runDepCruise(
      REPO_ROOT,
      ["apps", "packages", "tools"],
      "json",
    );
    const parsed = parseJson(jsonRun.stdout, DepCruiseJsonOutputSchema);
    expect(parsed.summary.error).toBe(0);
    expect(parsed.summary.violations).toEqual([]);

    const errLongRun = await runDepCruise(
      REPO_ROOT,
      ["apps", "packages", "tools"],
      "err-long",
    );
    expect(errLongRun.exitCode).toBe(0);
  });

  it("正例：apps 只通过包名引 packages，tools 通过包名引 packages，后台分层只向下引用", async () => {
    const result = await cruiseTempWorkspace({
      "packages/contract/src/index.ts": 'export const VERSION = "1";\n',
      "packages/i18n/src/index.ts": 'export const LABEL = "ok";\n',
      "apps/server/src/adapters/store.ts":
        'import { VERSION } from "@orca-board/contract";\nexport function readVersion(): string { return VERSION; }\n',
      "apps/server/src/service/status.ts":
        'import { readVersion } from "../adapters/store.ts";\nexport function getStatus(): string { return readVersion(); }\n',
      "apps/server/src/api/routes.ts":
        'import { getStatus } from "../service/status.ts";\nexport function handleStatus(): string { return getStatus(); }\n',
      "apps/server/src/api/routes.test.ts":
        'import { readVersion } from "../adapters/store.ts";\nimport { handleStatus } from "./routes.ts";\nexport const tested = handleStatus() + readVersion();\n',
      "apps/server/src/index.ts":
        'import { handleStatus } from "./api/routes.ts";\nimport { getStatus } from "./service/status.ts";\nimport { readVersion } from "./adapters/store.ts";\nexport const boot = [handleStatus(), getStatus(), readVersion()];\n',
      "apps/board/src/index.ts":
        'import { VERSION } from "@orca-board/contract";\nimport { LABEL } from "@orca-board/i18n";\nexport const view = `${VERSION}:${LABEL}`;\n',
      "apps/cli/src/index.ts":
        'import { VERSION } from "@orca-board/contract";\nexport const cliVersion = VERSION;\n',
      "tools/sample.ts":
        'import { VERSION } from "@orca-board/contract";\nexport const checked = VERSION;\n',
    });

    expect(result.exitCode).toBe(0);
    expect(result.json.summary.violations).toEqual([]);
  });

  it("反例：apps 之间互引会被拦，且报错写明怎么改", async () => {
    const result = await cruiseTempWorkspace({
      "apps/server/src/index.ts": 'export const serverSecret = "s";\n',
      "apps/board/src/index.ts":
        'import { serverSecret } from "@orca-board/server";\nexport const leak = serverSecret;\n',
      "apps/cli/src/index.ts":
        'import { leak } from "@orca-board/board";\nexport const x = leak;\n',
    });

    expect(result.exitCode).not.toBe(0);
    const rules = result.json.summary.violations.map((v) => v.rule.name);
    expect(rules).toContain("no-cross-app-imports");
    expect(result.errLongOutput).toContain("packages/");
  });

  it("反例：用相对路径引到自己包外会被拦（含 apps、packages、tools）", async () => {
    const result = await cruiseTempWorkspace({
      "packages/contract/src/internal.ts": 'export const secret = "internal";\n',
      "apps/server/src/index.ts":
        'import { secret } from "../../../packages/contract/src/internal.ts";\nexport const a = secret;\n',
      "packages/i18n/src/index.ts":
        'import { secret } from "../../contract/src/internal.ts";\nexport const b = secret;\n',
      "tools/bad.ts":
        'import { secret } from "../packages/contract/src/internal.ts";\nexport const c = secret;\n',
    });

    expect(result.exitCode).not.toBe(0);
    const rules = result.json.summary.violations.map((v) => v.rule.name);
    expect(rules).toContain("no-relative-cross-package-import");
    expect(rules).toContain("no-tools-relative-escape");
    expect(result.errLongOutput).toContain("@orca-board/contract");
  });

  it("反例：apps 引 tools、packages 反引 apps/tools、tools 引 apps 都会被拦", async () => {
    const result = await cruiseTempWorkspace({
      "tools/helper.ts": "export const helper = 1;\n",
      "apps/server/src/index.ts":
        'import { helper } from "../../../tools/helper.ts";\nexport const a = helper;\n',
      "packages/contract/src/index.ts":
        'import { a } from "@orca-board/server";\nexport const b = a;\n',
      "tools/bad-app-ref.ts":
        'import { a } from "@orca-board/server";\nexport const c = a;\n',
    });

    expect(result.exitCode).not.toBe(0);
    const rules = result.json.summary.violations.map((v) => v.rule.name);
    expect(rules).toContain("apps-no-tools-import");
    expect(rules).toContain("packages-no-apps-or-tools-import");
    expect(rules).toContain("tools-no-apps-import");
  });

  it("反例：绕过 package.json exports 偷引子包内部路径会被 dependency-cruiser 和 tsc 双重拦下", async () => {
    const result = await cruiseTempWorkspace({
      "packages/contract/src/internal.ts": 'export const secret = "s";\n',
      "apps/server/src/index.ts":
        'import { secret } from "@orca-board/contract/src/internal.ts";\nexport const x = secret;\n',
    });

    expect(result.exitCode).not.toBe(0);
    const rules = result.json.summary.violations.map((v) => v.rule.name);
    expect(rules).toContain("no-cross-package-internal-bypass");
    expect(result.errLongOutput).toContain("src/index.ts");

    // 同时验证真实仓库 tsconfig + package.json exports 下 tsc 拦住内部子路径
    const probePath = join(REPO_ROOT, "apps/server/src/__exports-probe.ts");
    const diags = typecheckVirtualFiles(
      join(REPO_ROOT, "tsconfig.json"),
      new Map([
        [
          probePath,
          'import { parseJson } from "@orca-board/contract/src/parse-json.ts";\nexport const ref = parseJson;\n',
        ],
      ]),
    );
    expect(diags.length).toBeGreaterThan(0);
    expect(diags.some((d) => d.code === 2307)).toBe(true);
  });

  it("反例：循环引用会被拦（包内循环与跨包循环）", async () => {
    const result = await cruiseTempWorkspace({
      "apps/server/src/service/a.ts":
        'import { b } from "./b.ts";\nexport const a = b + 1;\n',
      "apps/server/src/service/b.ts":
        'import { a } from "./a.ts";\nexport const b = a + 1;\n',
      "packages/contract/src/index.ts":
        'import { label } from "@orca-board/i18n";\nexport const contractVal = label;\n',
      "packages/i18n/src/index.ts":
        'import { contractVal } from "@orca-board/contract";\nexport const label = contractVal;\n',
    });

    expect(result.exitCode).not.toBe(0);
    const circularViolations = result.json.summary.violations.filter(
      (v) => v.rule.name === "no-circular",
    );
    expect(
      circularViolations.some((v) => v.from.startsWith("apps/server/")),
    ).toBe(true);
    expect(
      circularViolations.some((v) => v.from.startsWith("packages/")),
    ).toBe(true);
    expect(result.errLongOutput).toContain("循环依赖");
  });

  it("反例：生产代码引用测试文件会被拦", async () => {
    const result = await cruiseTempWorkspace({
      "packages/contract/src/sample.test.ts": "export const fixture = 1;\n",
      "packages/contract/src/index.ts":
        'import { fixture } from "./sample.test.ts";\nexport const leaked = fixture;\n',
    });

    expect(result.exitCode).not.toBe(0);
    const rules = result.json.summary.violations.map((v) => v.rule.name);
    expect(rules).toContain("no-prod-import-test");
    expect(result.errLongOutput).toContain("测试文件");
  });

  it("反例：后台内部分层越界全部被拦（adapters→service、adapters→api、service→api、api→adapters）", async () => {
    const result = await cruiseTempWorkspace({
      "apps/server/src/adapters/a.ts":
        'import { s } from "../service/s.ts";\nimport { r } from "../api/r.ts";\nexport const a = s + r;\n',
      "apps/server/src/service/s.ts":
        'import { r } from "../api/r.ts";\nexport const s = r + 1;\n',
      "apps/server/src/api/r.ts":
        'import { a } from "../adapters/a.ts";\nexport const r = a + 1;\n',
    });

    expect(result.exitCode).not.toBe(0);
    const rules = result.json.summary.violations.map((v) => v.rule.name);
    expect(rules).toContain("server-adapters-no-upward-import");
    expect(rules).toContain("server-service-no-upward-import");
    expect(rules).toContain("server-api-no-direct-adapters-import");
    expect(result.errLongOutput).toContain("外部适配层");
    expect(result.errLongOutput).toContain("业务层");
    expect(result.errLongOutput).toContain("接口层");
  });

  it("反例：看板代码引用 Node 内置模块或 Node 全局类型会被 dependency-cruiser 和 tsconfig 双重拦下", async () => {
    const depResult = await cruiseTempWorkspace({
      "apps/board/src/index.ts":
        'import { readFile } from "node:fs/promises";\nexport const bad = readFile;\n',
    });

    expect(depResult.exitCode).not.toBe(0);
    const rules = depResult.json.summary.violations.map((v) => v.rule.name);
    expect(rules).toContain("board-no-node-core");
    expect(depResult.errLongOutput).toContain("apps/server");

    // 同时验证真实 apps/board/tsconfig.json 不带 Node 类型（先红），DOM 类型正常通过（变绿）
    const boardTsconfig = join(REPO_ROOT, "apps/board/tsconfig.json");
    const badBoardFile = join(REPO_ROOT, "apps/board/src/__node-probe.ts");
    const badDiags = typecheckVirtualFiles(
      boardTsconfig,
      new Map([
        [
          badBoardFile,
          'import { readFile } from "node:fs";\nexport const a = process.cwd();\nexport const b = Buffer.from("x");\nexport const c = readFile;\n',
        ],
      ]),
    );
    expect(badDiags.length).toBeGreaterThanOrEqual(3);

    const goodBoardFile = join(REPO_ROOT, "apps/board/src/__dom-probe.ts");
    const goodDiags = typecheckVirtualFiles(
      boardTsconfig,
      new Map([
        [
          goodBoardFile,
          "export function getBoardTitle(): string { return document.title + window.location.pathname; }\n",
        ],
      ]),
    );
    expect(goodDiags).toEqual([]);
  });
});
