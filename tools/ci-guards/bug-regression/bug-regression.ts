import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  RepoRelativePathSchema,
  formatUnknownError,
  isEnoentError,
  runCommandBuffer,
} from "../../quality/check-shared.ts";
import { buildCiCheckEnv } from "../ci-env/ci-env.ts";
import { listGitDiffChangedFiles, readGitBlobText } from "../pr-policy/base-config-sync.ts";
import {
  evaluateOldCodeTestRun,
  findChangedTestFiles,
  findChangedTestHelperFiles,
  formatBugRegressionReport,
  parseVitestJsonReport,
  type BugRegressionRunResult,
  type VitestJsonReport,
} from "./bug-regression-eval.ts";

export { formatBugRegressionReport, type BugRegressionRunResult };

function runCapturedCommand(params: {
  readonly bin: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
}): Promise<{
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(params.bin, params.args, {
      cwd: params.cwd,
      env: params.env,
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });
    child.on("error", rejectPromise);
    child.on("close", (code) => {
      resolvePromise({
        code: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

async function installOldWorktreeDependencies(
  worktreeDir: string,
  env: Record<string, string | undefined>,
): Promise<void> {
  const baseFlags = ["--frozen-lockfile", "--ignore-scripts", "--reporter=silent"];
  const offline = await runCapturedCommand({
    bin: "pnpm",
    args: ["install", "--offline", ...baseFlags],
    cwd: worktreeDir,
    env,
  });
  if (offline.code === 0) {
    return;
  }
  const fallback = await runCapturedCommand({
    bin: "pnpm",
    args: ["install", "--prefer-offline", ...baseFlags],
    cwd: worktreeDir,
    env,
  });
  if (fallback.code !== 0) {
    const stderrText = fallback.stderr.trim();
    const detail = stderrText.length > 0 ? stderrText : fallback.stdout.trim();
    throw new Error(`在旧代码临时工作树安装依赖失败：${detail}`);
  }
}

async function copyHeadTestFilesToWorktree(params: {
  readonly cwd: string;
  readonly headSha: string;
  readonly worktreeDir: string;
  readonly testedFiles: readonly string[];
}): Promise<void> {
  for (const testFile of params.testedFiles) {
    const validated = RepoRelativePathSchema.parse(testFile);
    const content = await readGitBlobText(params.cwd, params.headSha, validated);
    if (content === null) {
      throw new Error(`无法从 ${params.headSha} 读取测试文件 ${validated}`);
    }
    const targetPath = join(params.worktreeDir, validated);
    await mkdir(dirname(targetPath), { recursive: true });
    await writeFile(targetPath, content, "utf8");
  }
}

async function readOptionalVitestReport(
  reportPath: string,
): Promise<VitestJsonReport | null> {
  try {
    return parseVitestJsonReport(await readFile(reportPath, "utf8"));
  } catch (err: unknown) {
    if (isEnoentError(err)) {
      return null;
    }
    throw new Error(`解析旧代码 Vitest JSON 报告失败：${formatUnknownError(err)}`, {
      cause: err,
    });
  }
}

async function cleanupWorktree(
  cwd: string,
  worktreeDir: string,
  tempRoot: string,
): Promise<void> {
  try {
    await runCommandBuffer("git", ["worktree", "remove", "--force", worktreeDir], cwd);
  } catch (err: unknown) {
    process.stderr.write(`清理临时 worktree 警告：${formatUnknownError(err)}\n`);
  }
  await rm(tempRoot, { recursive: true, force: true });
}

async function executeOldWorktreeVitest(params: {
  readonly cwd: string;
  readonly mergeBaseSha: string;
  readonly headSha: string;
  readonly worktreeDir: string;
  readonly reportPath: string;
  readonly testedFiles: readonly string[];
  readonly helperFiles: readonly string[];
}): Promise<BugRegressionRunResult> {
  const ciEnv = buildCiCheckEnv(process.env);
  await runCommandBuffer(
    "git",
    ["worktree", "add", "--detach", params.worktreeDir, params.mergeBaseSha],
    params.cwd,
  );
  await installOldWorktreeDependencies(params.worktreeDir, ciEnv);
  await copyHeadTestFilesToWorktree({
    cwd: params.cwd,
    headSha: params.headSha,
    worktreeDir: params.worktreeDir,
    testedFiles: [...params.testedFiles, ...params.helperFiles],
  });
  const runResult = await runCapturedCommand({
    bin: "pnpm",
    args: [
      "exec",
      "vitest",
      "run",
      "--reporter=verbose",
      "--reporter=json",
      `--outputFile=${params.reportPath}`,
      ...params.testedFiles,
    ],
    cwd: params.worktreeDir,
    env: ciEnv,
  });
  const report = await readOptionalVitestReport(params.reportPath);
  const evaluation = evaluateOldCodeTestRun({
    testedFiles: params.testedFiles,
    exitCode: runResult.code,
    stdout: runResult.stdout,
    stderr: runResult.stderr,
    report,
  });
  return {
    ok: evaluation.ok,
    mergeBaseSha: params.mergeBaseSha,
    headSha: params.headSha,
    testedFiles: params.testedFiles,
    evaluation,
    rawStdout: runResult.stdout,
    rawStderr: runResult.stderr,
  };
}

/**
 * 在隔离的 merge-base git worktree 上覆写 PR 新增/修改的测试文件并运行 Vitest，验证旧代码必然失败。
 */
export async function runBugRegressionCheck(params: {
  readonly cwd: string;
  readonly mergeBaseSha: string;
  readonly headSha: string;
}): Promise<BugRegressionRunResult> {
  const changedFiles = await listGitDiffChangedFiles(
    params.cwd,
    params.mergeBaseSha,
    params.headSha,
  );
  const testedFiles = findChangedTestFiles(changedFiles);
  const helperFiles = findChangedTestHelperFiles(changedFiles);
  if (testedFiles.length === 0) {
    const evaluation = evaluateOldCodeTestRun({
      testedFiles,
      exitCode: 0,
      stdout: "",
      stderr: "",
      report: null,
    });
    return {
      ok: false,
      mergeBaseSha: params.mergeBaseSha,
      headSha: params.headSha,
      testedFiles,
      evaluation,
      rawStdout: "",
      rawStderr: "",
    };
  }

  const tempRoot = await mkdtemp(join(tmpdir(), "orca-bug-regression-"));
  const worktreeDir = join(tempRoot, "old-worktree");
  const reportPath = join(tempRoot, "vitest-report.json");

  try {
    return await executeOldWorktreeVitest({
      cwd: params.cwd,
      mergeBaseSha: params.mergeBaseSha,
      headSha: params.headSha,
      worktreeDir,
      reportPath,
      testedFiles,
      helperFiles,
    });
  } finally {
    await cleanupWorktree(params.cwd, worktreeDir, tempRoot);
  }
}
