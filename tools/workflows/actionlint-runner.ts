import { delimiter, join, relative, resolve } from "node:path";
import { parseJson } from "@orca-board/contract";
import { z } from "zod";
import { isExecutableFile } from "../guard/fs-binary.ts";
import { captureCommand } from "../guard/types.ts";
import type { WorkflowViolation } from "./policy.ts";

const PINNED_ACTIONLINT_VERSION = "1.7.12";

const ActionlintDiagnosticSchema = z.object({
  message: z.string(),
  filepath: z.string(),
  line: z.number().int().positive(),
  column: z.number().int().positive(),
  kind: z.string(),
});

const ActionlintOutputSchema = z.array(ActionlintDiagnosticSchema);

async function findExecutableInPath(
  binaryName: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string | null> {
  for (const dir of (env["PATH"] ?? "").split(delimiter)) {
    if (dir.length === 0) continue;
    const candidate = join(dir, binaryName);
    if (await isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * 按顺序查找 actionlint 可执行文件：
 * 1) 显式参数或 ORCA_BOARD_ACTIONLINT_BIN；
 * 2) 仓内固定版本缓存 node_modules/.cache/orca-board/bin/actionlint；
 * 3) PATH 中的 actionlint（CI 安装到 $RUNNER_TEMP/bin 并写入 GITHUB_PATH）。
 */
export async function resolveActionlintBinary(params: {
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly explicitBin?: string;
}): Promise<string> {
  const env = params.env ?? process.env;
  const explicit =
    params.explicitBin?.trim() ?? env["ORCA_BOARD_ACTIONLINT_BIN"]?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    if (await isExecutableFile(explicit)) {
      return explicit;
    }
    throw new Error(
      `指定的 actionlint 不可执行："${explicit}"。请运行 tools/install-actionlint.sh 安装固定版本（${PINNED_ACTIONLINT_VERSION}）。`,
    );
  }

  const localCached = join(
    params.cwd,
    "node_modules",
    ".cache",
    "orca-board",
    "bin",
    "actionlint",
  );
  if (await isExecutableFile(localCached)) {
    return localCached;
  }

  const fromPath = await findExecutableInPath("actionlint", env);
  if (fromPath !== null) {
    return fromPath;
  }

  throw new Error(
    `未找到 actionlint 可执行文件。请先运行 tools/install-actionlint.sh 安装固定版本（${PINNED_ACTIONLINT_VERSION}）到仓内缓存，再重跑 pnpm run check:workflows。`,
  );
}

function normalizeDiagnosticPath(cwd: string, rawFilePath: string): string {
  const absPath = resolve(cwd, rawFilePath);
  const relPath = relative(cwd, absPath).replace(/\\/gu, "/");
  return relPath.length > 0 && !relPath.startsWith("..") ? relPath : rawFilePath;
}

/**
 * 调用 actionlint 对指定工作流文件做语法、schema、表达式与内联 shell 静态检查。
 */
export async function runActionlintOnFiles(params: {
  readonly cwd: string;
  readonly workflowPaths: readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly actionlintBin?: string;
}): Promise<readonly WorkflowViolation[]> {
  if (params.workflowPaths.length === 0) {
    return [];
  }
  const env = params.env ?? process.env;
  const bin = await resolveActionlintBinary({
    cwd: params.cwd,
    env,
    ...(params.actionlintBin !== undefined
      ? { explicitBin: params.actionlintBin }
      : {}),
  });

  const res = await captureCommand(
    bin,
    ["-format", "{{json .}}", "--", ...params.workflowPaths],
    params.cwd,
    env,
  );

  const trimmedOut = res.stdout.trim();
  if (res.exitCode === 0 && trimmedOut.length === 0) {
    return [];
  }
  if (trimmedOut.length === 0) {
    const errDetail = res.stderr.trim();
    throw new Error(
      `actionlint 以退出码 ${String(res.exitCode)} 异常结束且未输出 JSON 诊断${errDetail.length > 0 ? `：${errDetail}` : ""}`,
    );
  }

  const diagnostics = parseJson(trimmedOut, ActionlintOutputSchema);
  return diagnostics.map((item): WorkflowViolation => ({
    path: normalizeDiagnosticPath(params.cwd, item.filepath),
    rule: `actionlint/${item.kind}`,
    line: item.line,
    column: item.column,
    message: item.message,
  }));
}
