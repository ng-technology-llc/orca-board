import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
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

const WORKSPACE_PACKAGES = [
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

async function createTempWorkspace(
  files: Readonly<Record<string, string>>,
  tempRoot: string = tmpdir(),
): Promise<string> {
  const tempDir = await mkdtemp(join(tempRoot, "orca-deps-test-"));
  const scopeDir = join(tempDir, "node_modules", "@orca-board");
  await Promise.all([
    mkdir(scopeDir, { recursive: true }),
    mkdir(join(tempDir, "tools"), { recursive: true }),
    writeFile(
      join(tempDir, "package.json"),
      JSON.stringify({ name: "fixture-root", private: true, type: "module" }),
    ),
    writeFile(
      join(tempDir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { module: "nodenext", target: "es2024", strict: true, noEmit: true },
        include: ["apps/**/*.ts", "packages/**/*.ts", "tools/**/*.ts"],
      }),
    ),
  ]);

  await Promise.all(
    WORKSPACE_PACKAGES.map(async ([relDir, pkgName]) => {
      const absPkgDir = join(tempDir, relDir);
      await mkdir(join(absPkgDir, "src"), { recursive: true });
      await Promise.all([
        writeFile(
          join(absPkgDir, "package.json"),
          JSON.stringify({ name: pkgName, private: true, type: "module", exports: { ".": "./src/index.ts" } }),
        ),
        writeFile(join(absPkgDir, "src", "index.ts"), "export {};\n"),
        symlink(absPkgDir, join(scopeDir, pkgName.slice("@orca-board/".length)), "dir"),
      ]);
    }),
  );

  await Promise.all(
    Object.entries(files).map(async ([relPath, content]) => {
      const fullPath = join(tempDir, relPath);
      await mkdir(dirname(fullPath), { recursive: true });
      await writeFile(fullPath, content);
    }),
  );
  return tempDir;
}

export async function cruiseTempWorkspace(
  files: Readonly<Record<string, string>>,
  targets: readonly string[] = ["apps", "packages", "tools"],
  cruiseOptions?: { readonly tempRoot?: string },
): Promise<{
  readonly exitCode: number;
  readonly result: ICruiseResult;
  readonly errLongOutput: string;
}> {
  if (baseCruiseOptions === undefined) {
    throw new Error("未初始化 dependency-cruiser 配置");
  }
  const tempDir = await createTempWorkspace(files, cruiseOptions?.tempRoot);
  try {
    const canonicalBaseDir = await realpath(tempDir);
    const options: ICruiseOptions = {
      ...baseCruiseOptions,
      baseDir: canonicalBaseDir,
      tsConfig: { fileName: join(canonicalBaseDir, "tsconfig.json") },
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

const CACHED_NODE_MODULES_DTS = new Map<string, ts.SourceFile>();

export function typecheckVirtualFiles(
  tsconfigPath: string,
  virtualFiles: ReadonlyMap<string, string>,
): ReadonlyMap<string, readonly ts.Diagnostic[]> {
  const configFile = ts.readConfigFile(tsconfigPath, (path) => ts.sys.readFile(path));
  if (configFile.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"));
  }
  const parseHost: ts.ParseConfigHost = {
    useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
    readDirectory: () => [],
    fileExists: (path) => ts.sys.fileExists(path),
    readFile: (path) => ts.sys.readFile(path),
  };
  const parsed = ts.parseJsonConfigFileContent(configFile.config, parseHost, dirname(tsconfigPath));
  const host = ts.createCompilerHost(parsed.options);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  const originalFileExists = host.fileExists.bind(host);

  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    const content = virtualFiles.get(fileName);
    if (content !== undefined) {
      return ts.createSourceFile(fileName, content, languageVersion);
    }
    const isImmutableDts = fileName.includes("/node_modules/") && fileName.endsWith(".d.ts");
    if (isImmutableDts) {
      const cached = CACHED_NODE_MODULES_DTS.get(fileName);
      if (cached !== undefined) return cached;
    }
    const loaded = originalGetSourceFile(fileName, languageVersion, ...rest);
    if (isImmutableDts && loaded !== undefined) {
      CACHED_NODE_MODULES_DTS.set(fileName, loaded);
    }
    return loaded;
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
