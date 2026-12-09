import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  cruise,
  format,
  type ICruiseOptions,
  type ICruiseResult,
} from "dependency-cruiser";
import extractDepcruiseOptions from "dependency-cruiser/config-utl/extract-depcruise-options";
import ts from "typescript";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DEPCRUISE_BIN = join(REPO_ROOT, "node_modules", ".bin", "depcruise");
const DEPCRUISE_CONFIG = join(REPO_ROOT, ".dependency-cruiser.mjs");

let baseCruiseOptions: ICruiseOptions | undefined;

export interface CommandOutput {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export async function initBaseCruiseOptions(): Promise<void> {
  baseCruiseOptions = await extractDepcruiseOptions(DEPCRUISE_CONFIG);
}

export function runDepCruiseCli(
  cwd: string,
  targets: readonly string[],
): Promise<CommandOutput> {
  return new Promise<CommandOutput>((resolvePromise, rejectPromise) => {
    execFile(
      DEPCRUISE_BIN,
      ["--config", DEPCRUISE_CONFIG, "--output-type", "err-long", ...targets],
      { cwd, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error === null) {
          resolvePromise({ exitCode: 0, stdout, stderr });
          return;
        }
        const code = "code" in error && typeof error.code === "number" ? error.code : null;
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
    ["packages/host-runtime", "@orca-board/host-runtime"],
    ["packages/i18n", "@orca-board/i18n"],
    ["packages/leak-scan", "@orca-board/leak-scan"],
    ["packages/outbound-args", "@orca-board/outbound-args"],
  ] as const;

  await writeFile(
    join(tempDir, "package.json"),
    JSON.stringify({ name: "fixture-root", private: true, type: "module" }),
  );
  await writeFile(
    join(tempDir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { module: "nodenext", target: "es2024", strict: true, noEmit: true },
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
      JSON.stringify({ name: pkgName, private: true, type: "module", exports: { ".": "./src/index.ts" } }),
    );
    await writeFile(join(absPkgDir, "src", "index.ts"), "export {};\n");
    await symlink(absPkgDir, join(scopeDir, pkgName.slice("@orca-board/".length)), "dir");
  }

  await mkdir(join(tempDir, "tools"), { recursive: true });
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(tempDir, relPath);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content);
  }
  return tempDir;
}

export async function cruiseTempWorkspace(
  files: Readonly<Record<string, string>>,
  targets: readonly string[] = ["apps", "packages", "tools"],
): Promise<{
  readonly exitCode: number;
  readonly result: ICruiseResult;
  readonly errLongOutput: string;
}> {
  if (baseCruiseOptions === undefined) {
    throw new Error("未初始化 dependency-cruiser 配置");
  }
  const tempDir = await createTempWorkspace(files);
  try {
    const options: ICruiseOptions = {
      ...baseCruiseOptions,
      baseDir: tempDir,
      tsConfig: { fileName: join(tempDir, "tsconfig.json") },
      validate: true,
    };
    const cruised = await cruise([...targets], options);
    if (typeof cruised.output === "string") {
      throw new Error("预期 cruise 返回结构化结果对象，实际返回了字符串");
    }
    const formatted = await format(cruised.output, { outputType: "err-long" });
    return {
      exitCode: formatted.exitCode,
      result: cruised.output,
      errLongOutput: typeof formatted.output === "string" ? formatted.output : "",
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export function typecheckVirtualFiles(
  tsconfigPath: string,
  virtualFiles: ReadonlyMap<string, string>,
): ReadonlyMap<string, readonly ts.Diagnostic[]> {
  const configFile = ts.readConfigFile(tsconfigPath, (path) => ts.sys.readFile(path));
  if (configFile.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"));
  }
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, dirname(tsconfigPath));
  const host = ts.createCompilerHost(parsed.options);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  const originalFileExists = host.fileExists.bind(host);

  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    const content = virtualFiles.get(fileName);
    return content !== undefined
      ? ts.createSourceFile(fileName, content, languageVersion)
      : originalGetSourceFile(fileName, languageVersion, ...rest);
  };
  host.fileExists = (fileName) => virtualFiles.has(fileName) || originalFileExists(fileName);

  const probePaths = [...virtualFiles.keys()];
  const program = ts.createProgram(probePaths, parsed.options, host);
  const byFile = new Map<string, readonly ts.Diagnostic[]>();
  for (const probePath of probePaths) {
    const sourceFile = program.getSourceFile(probePath);
    byFile.set(probePath, sourceFile === undefined ? [] : ts.getPreEmitDiagnostics(program, sourceFile));
  }
  return byFile;
}
