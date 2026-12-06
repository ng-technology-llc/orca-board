import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJson } from "@orca-board/contract";
import { z } from "zod";

export const ALLOWED_ROOT_DIRS: ReadonlySet<string> = new Set([
  ".githooks",
  ".github",
  "apps",
  "docs",
  "packages",
  "tools",
]);

export const ALLOWED_ROOT_FILES: ReadonlySet<string> = new Set([
  ".dependency-cruiser.mjs",
  ".gitignore",
  ".gitleaks.toml",
  ".node-version",
  "AGENTS.md",
  "CLAUDE.md",
  "GLOSSARY.md",
  "README.md",
  "README.zh-CN.md",
  "eslint.config.ts",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
  "tsconfig.json",
  "vitest.config.ts",
]);

export const ALLOWED_APPS: ReadonlySet<string> = new Set([
  "board",
  "cli",
  "server",
]);

export const ALLOWED_PACKAGES: ReadonlySet<string> = new Set([
  "charters",
  "contract",
  "i18n",
]);

export const WORKSPACE_PACKAGES: readonly string[] = [
  "apps/board",
  "apps/cli",
  "apps/server",
  "packages/charters",
  "packages/contract",
  "packages/i18n",
];

/**
 * git ls-files -z 拆出的跟踪文件路径校验：非空相对路径，禁止绝对路径、反斜杠、空字符及 . / .. 段。
 */
export const RepoRelativePathSchema = z
  .string()
  .min(1)
  .refine((filePath) => {
    if (
      filePath.startsWith("/") ||
      filePath.includes("\\") ||
      filePath.includes("\0")
    ) {
      return false;
    }
    const segments = filePath.split("/");
    return !segments.some(
      (seg) => seg.length === 0 || seg === "." || seg === "..",
    );
  }, "git 跟踪文件路径越界或包含非法字符");

export const GitTrackedFilesSchema = z.array(RepoRelativePathSchema);

const PackageJsonObjectSchema = z.record(z.string(), z.unknown());

const EntryTargetSchema = z
  .string()
  .min(1)
  .refine((target) => {
    if (!target.startsWith("./src/")) {
      return false;
    }
    if (target.includes("*") || target.includes("\\") || target.includes("\0")) {
      return false;
    }
    const segments = target.slice(2).split("/");
    return !segments.some(
      (seg) => seg.length === 0 || seg === "." || seg === "..",
    );
  }, '入口路径必须是 "./src/..." 且不含通配符或越界段');

const SingleEntryExportsSchema = z
  .record(z.string(), z.unknown())
  .superRefine((exportsMap, ctx) => {
    const keys = Object.keys(exportsMap);
    if (keys.length !== 1 || keys[0] !== ".") {
      ctx.addIssue({
        code: "custom",
        message: `exports 只能暴露单一入口 "."，当前键为：${keys.length > 0 ? keys.join("、") : "（空）"}`,
      });
      return;
    }
    const parsedTarget = EntryTargetSchema.safeParse(exportsMap["."]);
    if (!parsedTarget.success) {
      ctx.addIssue({
        code: "custom",
        message: 'exports["."] 必须是指向包内单一入口文件的相对路径（如 "./src/index.ts"），不能含通配符',
      });
    }
  });

export interface LayoutViolation {
  readonly path: string;
  readonly message: string;
}

export interface LayoutCheckSource {
  readonly listTrackedFiles: () => Promise<readonly string[]>;
  readonly readTrackedFileText: (filePath: string) => Promise<string | null>;
}

export interface LayoutCheckResult {
  readonly ok: boolean;
  readonly checkedFiles: number;
  readonly violations: readonly LayoutViolation[];
}

function formatUnknownError(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err === "string") {
    return err;
  }
  if (err === undefined) {
    return "未知错误";
  }
  return JSON.stringify(err);
}

function isEnoentError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    err.code === "ENOENT"
  );
}

function compareCodeUnitOrder(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function suggestDestinationForRootFile(fileName: string): string {
  if (ALLOWED_ROOT_DIRS.has(fileName)) {
    return `根目录 "${fileName}" 已登记为目录而非文件；请删除该文件并把内容放进 ${fileName}/ 目录内对应位置（见 docs/adr/0012-code-standards-layout-docs.md）。`;
  }
  if (/\.(?:ts|tsx|js|jsx|mjs|cjs)$/u.test(fileName)) {
    return `根目录不放未登记源码或脚本：可运行代码请放到 apps/server、apps/board 或 apps/cli，共用模块请放到 packages/contract、packages/i18n 或 packages/charters，仓库检查脚本请放到 tools/（见 docs/adr/0012-code-standards-layout-docs.md）。`;
  }
  if (/\.md$/iu.test(fileName)) {
    return `根目录只放已登记的说明文件（AGENTS.md、CLAUDE.md、GLOSSARY.md、README.md、README.zh-CN.md）；其他文档请移到 docs/（ADR 放 docs/adr/，对外指南放 docs/guide/，调研放 docs/research/）。`;
  }
  if (/\.sh$/iu.test(fileName)) {
    return `根目录不放 shell 脚本；仓库自用检查或维护脚本请移到 tools/。`;
  }
  return `根目录只允许放置已登记的目录和配置文件；请移到 apps/、packages/、tools/ 或 docs/，确属仓库必需的根配置时请在 tools/check-layout.ts 登记（见 docs/adr/0012-code-standards-layout-docs.md）。`;
}

function suggestDestinationForRootDir(
  dirName: string,
  fileCount: number,
  samplePath: string,
): string {
  const countDesc = `（含 ${String(fileCount)} 个文件，例如 ${samplePath}）`;
  if (ALLOWED_ROOT_FILES.has(dirName)) {
    return `根目录 "${dirName}" 已登记为文件而非目录${countDesc}；请删掉该目录并把内容移回对应位置。`;
  }
  if (dirName === "src") {
    return `根目录不再保留 src/${countDesc}；请把可运行程序移到 apps/server、apps/board 或 apps/cli，共用模块移到 packages/contract、packages/i18n 或 packages/charters（见 docs/adr/0012-code-standards-layout-docs.md）。`;
  }
  if (dirName === "scripts") {
    return `根目录不使用 scripts/${countDesc}；仓库自用的检查和维护脚本请移到 tools/。`;
  }
  return `根目录未登记目录 "${dirName}/"${countDesc}；可运行程序放 apps/，共用包放 packages/，仓库检查放 tools/，文档放 docs/（见 docs/adr/0012-code-standards-layout-docs.md）。`;
}

function checkRootAndWorkspacePaths(
  sortedFiles: readonly string[],
): LayoutViolation[] {
  const violations: LayoutViolation[] = [];
  const unknownRootDirs = new Map<
    string,
    { count: number; samplePath: string }
  >();
  const unknownAppsDirs = new Map<
    string,
    { count: number; samplePath: string }
  >();
  const unknownPackagesDirs = new Map<
    string,
    { count: number; samplePath: string }
  >();

  for (const filePath of sortedFiles) {
    const segments = filePath.split("/");
    const top = segments[0];
    if (top === undefined) {
      continue;
    }

    if (segments.length === 1) {
      if (!ALLOWED_ROOT_FILES.has(top)) {
        violations.push({
          path: filePath,
          message: suggestDestinationForRootFile(top),
        });
      }
      continue;
    }

    if (!ALLOWED_ROOT_DIRS.has(top)) {
      const existing = unknownRootDirs.get(top);
      if (existing === undefined) {
        unknownRootDirs.set(top, { count: 1, samplePath: filePath });
      } else {
        existing.count += 1;
      }
      continue;
    }

    const second = segments[1];
    if (second === undefined) {
      continue;
    }

    if (top === "apps") {
      if (segments.length === 2) {
        violations.push({
          path: filePath,
          message:
            "apps/ 下不能直接放游离文件；请移入已登记的应用目录（apps/server、apps/board、apps/cli）或移到 docs/。",
        });
      } else if (!ALLOWED_APPS.has(second)) {
        const existing = unknownAppsDirs.get(second);
        if (existing === undefined) {
          unknownAppsDirs.set(second, { count: 1, samplePath: filePath });
        } else {
          existing.count += 1;
        }
      }
      continue;
    }

    if (top === "packages") {
      if (segments.length === 2) {
        violations.push({
          path: filePath,
          message:
            "packages/ 下不能直接放游离文件；请移入已登记的共用包目录（packages/contract、packages/i18n、packages/charters）或移到 docs/。",
        });
      } else if (!ALLOWED_PACKAGES.has(second)) {
        const existing = unknownPackagesDirs.get(second);
        if (existing === undefined) {
          unknownPackagesDirs.set(second, { count: 1, samplePath: filePath });
        } else {
          existing.count += 1;
        }
      }
    }
  }

  for (const dirName of [...unknownRootDirs.keys()].sort(compareCodeUnitOrder)) {
    const info = unknownRootDirs.get(dirName);
    if (info !== undefined) {
      violations.push({
        path: `${dirName}/`,
        message: suggestDestinationForRootDir(
          dirName,
          info.count,
          info.samplePath,
        ),
      });
    }
  }

  for (const appName of [...unknownAppsDirs.keys()].sort(compareCodeUnitOrder)) {
    const info = unknownAppsDirs.get(appName);
    if (info !== undefined) {
      violations.push({
        path: `apps/${appName}/`,
        message: `apps/ 下未登记应用目录 "apps/${appName}/"（含 ${String(info.count)} 个文件，例如 ${info.samplePath}）；已登记应用只有 apps/server、apps/board、apps/cli，请移入对应目录（见 docs/adr/0012-code-standards-layout-docs.md）。`,
      });
    }
  }

  for (const pkgName of [...unknownPackagesDirs.keys()].sort(
    compareCodeUnitOrder,
  )) {
    const info = unknownPackagesDirs.get(pkgName);
    if (info !== undefined) {
      violations.push({
        path: `packages/${pkgName}/`,
        message: `packages/ 下未登记共用包目录 "packages/${pkgName}/"（含 ${String(info.count)} 个文件，例如 ${info.samplePath}）；已登记共用包只有 packages/contract、packages/i18n、packages/charters，请移入对应目录（见 docs/adr/0012-code-standards-layout-docs.md）。`,
      });
    }
  }

  return violations;
}

async function checkWorkspacePackageExports(
  trackedSet: ReadonlySet<string>,
  source: LayoutCheckSource,
): Promise<LayoutViolation[]> {
  const violations: LayoutViolation[] = [];

  for (const pkgDir of WORKSPACE_PACKAGES) {
    const pkgJsonPath = `${pkgDir}/package.json`;
    if (!trackedSet.has(pkgJsonPath)) {
      violations.push({
        path: pkgJsonPath,
        message: `缺少 ${pkgJsonPath}；请按 ADR 0012 创建该子包的 package.json，并在 "exports" 中只暴露单一入口（如 { ".": "./src/index.ts" }）。`,
      });
      continue;
    }

    const rawText = await source.readTrackedFileText(pkgJsonPath);
    if (rawText === null) {
      violations.push({
        path: pkgJsonPath,
        message: `无法读取 ${pkgJsonPath}；请确认该文件存在且为合法 UTF-8 JSON。`,
      });
      continue;
    }

    let pkgJson: Record<string, unknown>;
    try {
      pkgJson = parseJson(rawText, PackageJsonObjectSchema);
    } catch (err: unknown) {
      violations.push({
        path: pkgJsonPath,
        message: `${pkgJsonPath} 不是合法 JSON 对象（${formatUnknownError(err)}）；请修正后重试。`,
      });
      continue;
    }

    const parsedExports = SingleEntryExportsSchema.safeParse(pkgJson["exports"]);
    if (!parsedExports.success) {
      const detail = parsedExports.error.issues
        .map((issue) => issue.message)
        .join("；");
      violations.push({
        path: pkgJsonPath,
        message: `${pkgJsonPath} 的 "exports" 不符合「只露入口」规范（${detail}）；请改为仅含 "." 的对象（例如 { ".": "./src/index.ts" }）。`,
      });
      continue;
    }

    const entryTarget = EntryTargetSchema.parse(parsedExports.data["."]);
    const entryRepoPath = `${pkgDir}/${entryTarget.slice(2)}`;
    if (!trackedSet.has(entryRepoPath)) {
      violations.push({
        path: pkgJsonPath,
        message: `${pkgJsonPath} 的 exports["."] 指向 "${entryTarget}"，但仓库中未跟踪 ${entryRepoPath}；请创建该入口文件并纳入 git 跟踪。`,
      });
    }
  }

  return violations;
}

export async function checkLayout(
  source: LayoutCheckSource,
): Promise<LayoutCheckResult> {
  const trackedFiles = GitTrackedFilesSchema.parse(
    await source.listTrackedFiles(),
  );
  const sortedFiles = [...trackedFiles].sort(compareCodeUnitOrder);
  const trackedSet = new Set(sortedFiles);

  const pathViolations = checkRootAndWorkspacePaths(sortedFiles);
  const exportsViolations = await checkWorkspacePackageExports(
    trackedSet,
    source,
  );
  const violations = [...pathViolations, ...exportsViolations].sort((a, b) =>
    compareCodeUnitOrder(a.path, b.path),
  );

  return {
    ok: violations.length === 0,
    checkedFiles: sortedFiles.length,
    violations,
  };
}

function runCommandBuffer(
  command: string,
  args: readonly string[],
  cwd: string,
): Promise<Buffer> {
  return new Promise<Buffer>((resolvePromise, rejectPromise) => {
    execFile(
      command,
      args,
      { cwd, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error !== null) {
          const stderrText = new TextDecoder("utf-8", { fatal: false })
            .decode(stderr)
            .trim();
          rejectPromise(
            new Error(stderrText.length > 0 ? stderrText : error.message, {
              cause: error,
            }),
          );
          return;
        }
        resolvePromise(stdout);
      },
    );
  });
}

export function createDefaultSource(cwd: string): LayoutCheckSource {
  return {
    listTrackedFiles: async () => {
      const stdout = await runCommandBuffer("git", ["ls-files", "-z"], cwd);
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(stdout);
      const rawPaths = decoded
        .split("\0")
        .filter((entry) => entry.length > 0);
      return GitTrackedFilesSchema.parse(rawPaths);
    },

    readTrackedFileText: async (filePath) => {
      const validated = RepoRelativePathSchema.parse(filePath);
      const fullPath = join(cwd, validated);
      let stats;
      try {
        stats = await lstat(fullPath);
      } catch (err: unknown) {
        if (isEnoentError(err)) {
          return null;
        }
        throw err;
      }
      if (!stats.isFile()) {
        return null;
      }
      const buffer = await readFile(fullPath);
      if (buffer.includes(0)) {
        return null;
      }
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    },
  };
}

export function formatViolationReport(
  violations: readonly LayoutViolation[],
): string {
  return violations.map((v) => `${v.path}: ${v.message}`).join("\n");
}

async function runCli(): Promise<void> {
  const result = await checkLayout(createDefaultSource(process.cwd()));
  if (!result.ok) {
    process.stderr.write(
      `目录骨架与白名单检查未通过，共 ${String(result.violations.length)} 处问题：\n${formatViolationReport(result.violations)}\n`,
    );
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `目录骨架与白名单检查通过：已核对 ${String(result.checkedFiles)} 个跟踪文件与 ${String(WORKSPACE_PACKAGES.length)} 个子包入口配置。\n`,
  );
}

const entryArg = process.argv[1];
if (
  entryArg !== undefined &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entryArg)
) {
  runCli().catch((err: unknown) => {
    process.stderr.write(
      `目录骨架与白名单检查执行失败：${formatUnknownError(err)}\n`,
    );
    process.exitCode = 1;
  });
}
