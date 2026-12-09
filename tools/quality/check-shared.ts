import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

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

export interface CodeSpanRange {
  readonly start: number;
  readonly end: number;
  readonly tickCount: number;
  readonly content: string;
}

export function formatUnknownError(err: unknown): string {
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

export function isEnoentError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    err.code === "ENOENT"
  );
}

export function compareCodeUnitOrder(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function findMatchingBackticks(
  line: string,
  fromIndex: number,
  tickCount: number,
): number {
  let pos = fromIndex;
  while (pos < line.length) {
    if (line[pos] !== "`") {
      pos += 1;
      continue;
    }
    let runEnd = pos;
    while (runEnd < line.length && line[runEnd] === "`") {
      runEnd += 1;
    }
    if (runEnd - pos === tickCount) {
      return pos;
    }
    pos = runEnd;
  }
  return -1;
}

/**
 * 按 CommonMark 规则扫描单行中所有成对反引号行内代码区间。
 */
export function findBacktickCodeSpans(line: string): readonly CodeSpanRange[] {
  const spans: CodeSpanRange[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] !== "`") {
      i += 1;
      continue;
    }
    let openEnd = i;
    while (openEnd < line.length && line[openEnd] === "`") {
      openEnd += 1;
    }
    const tickCount = openEnd - i;
    const closeStart = findMatchingBackticks(line, openEnd, tickCount);
    if (closeStart === -1) {
      i = openEnd;
      continue;
    }
    const fullEnd = closeStart + tickCount;
    spans.push({
      start: i,
      end: fullEnd,
      tickCount,
      content: line.slice(openEnd, closeStart),
    });
    i = fullEnd;
  }
  return spans;
}

const UTF8_DECODER_FATAL = new TextDecoder("utf-8", { fatal: true });
const UTF8_DECODER_LENIENT = new TextDecoder("utf-8", { fatal: false });

export function runCommandBuffer(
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
          const stderrText = UTF8_DECODER_LENIENT.decode(stderr).trim();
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

export async function listGitTrackedFiles(
  cwd: string,
): Promise<readonly string[]> {
  const stdout = await runCommandBuffer("git", ["ls-files", "-z"], cwd);
  const decoded = UTF8_DECODER_FATAL.decode(stdout);
  const rawPaths = decoded.split("\0").filter((entry) => entry.length > 0);
  return GitTrackedFilesSchema.parse(rawPaths);
}

export async function listGitWorkspaceFiles(
  cwd: string,
): Promise<readonly string[]> {
  const stdout = await runCommandBuffer(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    cwd,
  );
  const decoded = UTF8_DECODER_FATAL.decode(stdout);
  const rawPaths = [
    ...new Set(decoded.split("\0").filter((entry) => entry.length > 0)),
  ].sort(compareCodeUnitOrder);
  return GitTrackedFilesSchema.parse(rawPaths);
}

export async function readRepoTrackedFileText(
  cwd: string,
  filePath: string,
  options?: { readonly fatalUtf8?: boolean },
): Promise<string | null> {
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
  const decoder = options?.fatalUtf8 === true ? UTF8_DECODER_FATAL : UTF8_DECODER_LENIENT;
  return decoder.decode(buffer);
}

export function runCliIfMain(
  metaUrl: string,
  label: string,
  runCli: () => Promise<void>,
): void {
  const entryArg = process.argv[1];
  if (
    entryArg !== undefined &&
    realpathSync(fileURLToPath(metaUrl)) === realpathSync(entryArg)
  ) {
    runCli().catch((err: unknown) => {
      process.stderr.write(`${label}执行失败：${formatUnknownError(err)}\n`);
      process.exitCode = 1;
    });
  }
}
