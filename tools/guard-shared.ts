import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants as fsConstants, realpathSync } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { parseJson } from "@orca-board/contract";

export const DEFAULT_GITLEAKS_CONFIG_TOML = "[extend]\nuseDefault = true\n";
export const GITLEAKS_IGNORE_ALLOW_FLAG = "--ignore-gitleaks-allow";
export const GITLEAKS_LEAK_EXIT_CODE = 2;
export const DEFAULT_GITLEAKS_TIMEOUT_MS = 20_000;
export const DEFAULT_GIT_GITLEAKS_TIMEOUT_MS = 60_000;
export const MAX_WRAPPER_DEPTH = 4;

const SELF_SCRIPT_PATH = fileURLToPath(import.meta.url);
const SELF_SCRIPT_DIR = dirname(SELF_SCRIPT_PATH);

export const ArgvSchema = z.array(z.string());

export const GitleaksFindingSchema = z.object({
  RuleID: z.string().min(1),
  Description: z.string().optional(),
  StartLine: z.number().int().nonnegative().optional(),
  File: z.string().optional(),
  Commit: z.string().optional(),
  Match: z.string().optional(),
  Secret: z.string().optional(),
});

export const GitleaksReportSchema = z.array(GitleaksFindingSchema);
export type GitleaksFinding = z.infer<typeof GitleaksFindingSchema>;

export type GitleaksScanOutcome =
  | { readonly kind: "clean" }
  | { readonly kind: "leaks"; readonly findings: readonly GitleaksFinding[] }
  | { readonly kind: "missing_binary" }
  | { readonly kind: "error"; readonly message: string };

const GitShaSchema = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/i);

export const PrePushUpdateSchema = z.object({
  localRef: z.string().min(1),
  localSha: GitShaSchema,
  remoteRef: z.string().min(1),
  remoteSha: GitShaSchema,
});

export type PrePushUpdate = z.infer<typeof PrePushUpdateSchema>;

export interface ScanSourceLine {
  readonly location: string;
  readonly text: string;
}

export interface ScanVirtualFile {
  /** 相对路径（如 "cert.p12"、"src/a.ts"）；用于按路径匹配的规则，元信息文件可省略。 */
  readonly relPath?: string;
  /** 来源位置前缀（如 "提交 12345678，文件 src/a.ts"）。 */
  readonly locationPrefix: string;
  readonly lines: readonly ScanSourceLine[];
}

export type LinesScanResult =
  | { readonly kind: "clean" }
  | { readonly kind: "leaks"; readonly findings: readonly string[] }
  | { readonly kind: "missing_binary" }
  | { readonly kind: "error"; readonly message: string };

export function isZeroSha(sha: string): boolean {
  return /^0+$/.test(sha);
}

export function formatUnknownError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return err === undefined ? "未知错误" : JSON.stringify(err);
}

export function getErrorCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    return typeof err.code === "string" ? err.code : undefined;
  }
  return undefined;
}

export function redactHomePrefix(filePath: string, homeDir: string): string {
  const home = homeDir.endsWith("/") ? homeDir.slice(0, -1) : homeDir;
  if (home.length === 0) return filePath;
  if (filePath === home) return "~";
  return filePath.startsWith(`${home}/`)
    ? `~/${filePath.slice(home.length + 1)}`
    : filePath;
}

/**
 * 解析本机私人词配置路径：优先 ORCA_BOARD_PRIVATE_GITLEAKS，否则 ~/.config/orca-board/gitleaks-private.toml。
 */
export function resolvePrivateConfigPath(
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
): string {
  const fromEnv = env["ORCA_BOARD_PRIVATE_GITLEAKS"]?.trim();
  return fromEnv !== undefined && fromEnv.length > 0
    ? fromEnv
    : join(homeDir, ".config", "orca-board", "gitleaks-private.toml");
}

export async function checkPrivateConfigReadable(
  filePath: string,
): Promise<string | null> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return "路径不是普通文件";
    await access(filePath, fsConstants.R_OK);
    const content = await readFile(filePath, "utf8");
    const hasRule = content
      .split(/\r?\n/)
      .some((line) => /^\s*\[\[rules\]\]\s*(?:#.*)?$/.test(line));
    if (!hasRule) return "配置未包含任何 [[rules]] 规则";
    return null;
  } catch (err: unknown) {
    return getErrorCode(err) === "ENOENT"
      ? "文件不存在"
      : formatUnknownError(err);
  }
}

export async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return false;
    await access(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * 检查命令（绝对/相对路径或 PATH 内命令名）是否指向可执行文件。
 */
export async function hasExecutableCommand(
  commandName: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<boolean> {
  if (commandName.includes("/")) {
    return isExecutableFile(commandName);
  }
  for (const dir of (env["PATH"] ?? "").split(delimiter)) {
    if (dir.length === 0) continue;
    if (await isExecutableFile(join(dir, commandName))) return true;
  }
  return false;
}

async function isSelfOrUnusableBinary(
  candidatePath: string,
  skipRealPaths: ReadonlySet<string>,
  wrapperMarkers: readonly string[],
): Promise<boolean> {
  try {
    const candidateReal = await realpath(candidatePath);
    if (skipRealPaths.has(candidateReal)) return true;
    const info = await stat(candidateReal);
    if (!info.isFile()) return true;
    await access(candidateReal, fsConstants.X_OK);
    // 兜底：若启动脚本未传 SHIM 环境变量，跳过引用替身脚本的轻量 #! 包装文件
    if (info.size > 0 && info.size <= 4096) {
      const head = (await readFile(candidateReal)).toString("utf8");
      if (
        head.startsWith("#!") &&
        wrapperMarkers.some((marker) => head.includes(marker))
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * 查找真正的底层可执行文件：优先显式环境变量，否则在 PATH 中跳过替身自身找下一个。
 */
export async function findRealBinary(params: {
  readonly binaryName: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly shimEnvVar: string;
  readonly realEnvVar: string;
  readonly selfPaths: readonly string[];
  readonly wrapperMarkers: readonly string[];
}): Promise<string | null> {
  const skipRealPaths = new Set<string>();
  const skipCandidates = [
    ...params.selfPaths,
    params.env[params.shimEnvVar]?.trim(),
  ];
  for (const p of skipCandidates) {
    if (p !== undefined && p.length > 0) {
      try {
        skipRealPaths.add(await realpath(p));
      } catch {
        // 忽略无效路径
      }
    }
  }

  const explicit = params.env[params.realEnvVar]?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return (await isSelfOrUnusableBinary(
      explicit,
      skipRealPaths,
      params.wrapperMarkers,
    ))
      ? null
      : explicit;
  }

  for (const dir of (params.env["PATH"] ?? "").split(delimiter)) {
    if (dir.length === 0) continue;
    const candidate = join(dir, params.binaryName);
    if (
      !(await isSelfOrUnusableBinary(
        candidate,
        skipRealPaths,
        params.wrapperMarkers,
      ))
    ) {
      return candidate;
    }
  }
  return null;
}

/**
 * 为仅用于扫描的副本在常见标点与非 ASCII 字符交界处补空格，
 * 避免 gitleaks 规则因紧贴句号、逗号、括号、Markdown/URL 符号或中文而漏检；
 * 原行照常保留，不影响含内部点/冒号的 JWT、邮箱或私人词。
 */
export function normalizeLineForScan(line: string): string {
  return line
    .replace(/[\ufeff\ufffe]/g, " ")
    .replace(/(?<![A-Za-z0-9_-])\.|\.(?![A-Za-z0-9_-])/g, " . ")
    .replace(/[,()[\]{}:!?<>|*~/&=]/g, " $& ")
    .replace(/([\x21-\x7e])(\P{ASCII})/gu, "$1 $2")
    .replace(/(\P{ASCII})([\x21-\x7e])/gu, "$1 $2");
}

const BLOCK_SEPARATOR_LINES = 6;

/**
 * 把待查行拼成喂给 gitleaks 的缓冲：
 * 原文区块完整连续在前（保持原本行距，避免拉断跨行规则），
 * 标点/中文规整副本区块与去 NUL 区块分别附在后面并映射回精确来源位置。
 */
export function buildScanPayload(lines: readonly ScanSourceLine[]): {
  readonly buffer: Buffer;
  readonly locate: (line: number | undefined) => string;
} {
  const rawBlock: Array<{ readonly text: string; readonly location: string }> = [];
  const normBlock: Array<{ readonly text: string; readonly location: string }> = [];
  const nulStrippedBlock: Array<{ readonly text: string; readonly location: string }> = [];
  let hasNormDiff = false;
  let hasNul = false;

  for (const entry of lines) {
    const clean = entry.text.endsWith("\r") ? entry.text.slice(0, -1) : entry.text;
    const safeRaw = clean.includes("\0") ? clean.replace(/\0/g, " ") : clean;
    rawBlock.push({ text: safeRaw, location: entry.location });

    const norm = normalizeLineForScan(safeRaw);
    if (norm !== safeRaw) hasNormDiff = true;
    normBlock.push({ text: norm, location: entry.location });

    if (clean.includes("\0")) {
      hasNul = true;
      const stripped = clean.replace(/\0/g, "");
      nulStrippedBlock.push({ text: stripped, location: entry.location });
      const strippedNorm = normalizeLineForScan(stripped);
      if (strippedNorm !== stripped) {
        nulStrippedBlock.push({ text: strippedNorm, location: entry.location });
      }
    }
  }

  const outLines: string[] = [];
  const locations: string[] = [];
  const appendBlock = (
    block: ReadonlyArray<{ readonly text: string; readonly location: string }>,
  ): void => {
    if (block.length === 0) return;
    if (outLines.length > 0) {
      for (let k = 0; k < BLOCK_SEPARATOR_LINES; k += 1) {
        outLines.push("");
        locations.push("位置未知");
      }
    }
    for (const item of block) {
      outLines.push(item.text);
      locations.push(item.location);
    }
  };

  if (rawBlock.some((item) => item.text.length > 0)) {
    appendBlock(rawBlock);
    if (hasNormDiff) appendBlock(normBlock);
    if (hasNul) appendBlock(nulStrippedBlock);
  }

  return {
    buffer: Buffer.from(outLines.length > 0 ? `${outLines.join("\n")}\n` : "", "utf8"),
    locate: (line) => {
      if (line === undefined || line <= 0) return "位置未知";
      return locations[line - 1] ?? `第 ${String(line)} 行`;
    },
  };
}

/**
 * 全仓库唯一调用 gitleaks 的底层入口（支持 stdin 与 dir）：
 * - 一律加 --ignore-gitleaks-allow（禁止行内放行标记）；
 * - stdin 在空临时目录作为 cwd 执行；dir 以受控批次目录为 cwd 扫描相对路径 "."
 *   （使 ^ 锚定路径规则对得上仓库相对路径，且不受 TMPDIR 路径片段影响，同时不落 .gitleaksignore）；
 * - 退出码 0 时必须核对标准输出为合法 JSON 空数组 []，防止 /bin/true 空跑放行。
 */
async function spawnGitleaksProcess(params: {
  readonly subcommand: "stdin" | "dir";
  readonly targetDir?: string;
  readonly mode: "default" | "private";
  readonly configPath?: string;
  readonly input?: Buffer;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin?: string;
  readonly timeoutMs?: number;
}): Promise<GitleaksScanOutcome> {
  const args = [
    params.subcommand,
    "--redact",
    "--no-banner",
    GITLEAKS_IGNORE_ALLOW_FLAG,
    "--exit-code",
    String(GITLEAKS_LEAK_EXIT_CODE),
    "--report-format",
    "json",
    "--report-path",
    "-",
  ];
  const childEnv: Record<string, string | undefined> = { ...params.env };
  delete childEnv["GITLEAKS_CONFIG"];
  delete childEnv["GITLEAKS_CONFIG_TOML"];

  if (params.mode === "default") {
    if (params.configPath !== undefined && params.configPath.length > 0) {
      args.push("--config", resolve(params.configPath));
    } else {
      childEnv["GITLEAKS_CONFIG_TOML"] = DEFAULT_GITLEAKS_CONFIG_TOML;
    }
  } else if (params.configPath !== undefined && params.configPath.length > 0) {
    args.push("--config", resolve(params.configPath));
  } else {
    return { kind: "error", message: "缺少本机私人词配置路径" };
  }

  let runCwd: string;
  let ownedTempCwd: string | null = null;
  if (params.subcommand === "dir") {
    if (params.targetDir === undefined) {
      return { kind: "error", message: "缺少 gitleaks dir 扫描目录" };
    }
    args.push(".");
    runCwd = params.targetDir;
  } else {
    ownedTempCwd = await mkdtemp(join(tmpdir(), "orca-gl-cwd-"));
    runCwd = ownedTempCwd;
  }
  const timeoutMs = params.timeoutMs ?? DEFAULT_GITLEAKS_TIMEOUT_MS;

  try {
    return await new Promise<GitleaksScanOutcome>((resolvePromise) => {
      let settled = false;
      const finish = (outcome: GitleaksScanOutcome): void => {
        if (!settled) {
          settled = true;
          resolvePromise(outcome);
        }
      };

      const child = spawn(params.gitleaksBin ?? "gitleaks", args, {
        cwd: runCwd,
        env: childEnv,
        stdio: [params.subcommand === "stdin" ? "pipe" : "ignore", "pipe", "pipe"],
      });
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        finish({
          kind: "error",
          message: `gitleaks 扫描超时（超过 ${String(timeoutMs / 1000)} 秒）`,
        });
      }, timeoutMs);

      child.stdout?.on("data", (c: Buffer) => stdoutChunks.push(c));
      child.stderr?.on("data", (c: Buffer) => stderrChunks.push(c));
      child.on("error", (err: unknown) => {
        clearTimeout(timer);
        finish(
          getErrorCode(err) === "ENOENT"
            ? { kind: "missing_binary" }
            : { kind: "error", message: `调用 gitleaks 失败：${formatUnknownError(err)}` },
        );
      });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        if (settled) return;
        const stdoutText = Buffer.concat(stdoutChunks).toString("utf8").trim();
        if (code === 0) {
          try {
            const parsed = parseJson(stdoutText, GitleaksReportSchema);
            finish(
              parsed.length === 0
                ? { kind: "clean" }
                : { kind: "leaks", findings: parsed },
            );
          } catch {
            finish({
              kind: "error",
              message: "gitleaks 返回 0 但未输出合法空报告，怀疑二进制无效，为防泄露已拦下",
            });
          }
          return;
        }
        if (code === GITLEAKS_LEAK_EXIT_CODE) {
          try {
            const findings = parseJson(stdoutText, GitleaksReportSchema);
            finish(
              findings.length > 0
                ? { kind: "leaks", findings }
                : { kind: "error", message: "gitleaks 报告命中但返回空列表，为防泄露已拦下" },
            );
          } catch (err: unknown) {
            finish({
              kind: "error",
              message: `gitleaks 结果解析失败（${formatUnknownError(err)}），为防泄露已拦下`,
            });
          }
          return;
        }
        const stderrText = Buffer.concat(stderrChunks).toString("utf8").trim();
        const detail =
          stderrText.length > 0
            ? stderrText.replace(/\r?\n/g, " | ").slice(0, 300)
            : signal !== null
              ? `收到信号 ${signal}`
              : `退出码 ${String(code)}`;
        finish({ kind: "error", message: `gitleaks 执行异常（${detail}）` });
      });

      if (params.subcommand === "stdin" && child.stdin !== null) {
        child.stdin.on("error", () => {
          // 子进程提前退出时忽略 EPIPE
        });
        child.stdin.end(params.input ?? Buffer.alloc(0));
      }
    });
  } finally {
    if (ownedTempCwd !== null) {
      await rm(ownedTempCwd, { recursive: true, force: true });
    }
  }
}

export function runGitleaksStdin(params: {
  readonly mode: "default" | "private";
  readonly configPath?: string;
  readonly input: Buffer;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin?: string;
  readonly timeoutMs?: number;
}): Promise<GitleaksScanOutcome> {
  return spawnGitleaksProcess({ subcommand: "stdin", ...params });
}

/**
 * 解析并校验 Git pre-push 钩子从标准输入传入的引用更新列表。
 */
export function parsePrePushUpdates(stdinText: string): readonly PrePushUpdate[] {
  const updates: PrePushUpdate[] = [];
  for (const rawLine of stdinText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const parts = line.split(/\s+/);
    if (parts.length !== 4) {
      throw new Error(`pre-push 输入行格式无效（期望 4 列，实际 ${String(parts.length)} 列）`);
    }
    updates.push(
      PrePushUpdateSchema.parse({
        localRef: parts[0],
        localSha: parts[1],
        remoteRef: parts[2],
        remoteSha: parts[3],
      }),
    );
  }
  return updates;
}

/**
 * 从 unified diff / combined merge diff 中按文件提取新增行与触及文件路径（跳过删除行），
 * 严格跟踪 hunk 行数计数，避免新增行内容以 "++ " / "--- " / "@@ " 开头被误判为文件头。
 */
export function parseDiffEntries(
  diffText: string,
  locationPrefix: string,
): readonly ScanVirtualFile[] {
  const files: ScanVirtualFile[] = [];
  let currentFile: string | null = null;
  let currentLines: ScanSourceLine[] = [];
  let pendingNewFile: string | null = null;
  let currentLine = 0;
  let prefixLen = 0;
  let remainingParents: number[] = [];
  let remainingNew = 0;

  const flush = (): void => {
    if (currentFile !== null) {
      files.push({
        relPath: currentFile,
        locationPrefix: `${locationPrefix}文件 ${currentFile}`,
        lines: currentLines,
      });
    }
    currentFile = null;
    currentLines = [];
  };

  const hunkRe = /^(@{2,})\s+((?:-\d+(?:,\d+)?\s+)+)\+(\d+)(?:,(\d+))?\s+\1/;

  for (const rawLine of diffText.split("\n")) {
    const inHunk =
      prefixLen > 0 &&
      (remainingNew > 0 || remainingParents.some((n) => n > 0));
    if (inHunk) {
      if (rawLine === "\\ No newline at end of file") continue;
      if (rawLine.length >= prefixLen) {
        const prefix = rawLine.slice(0, prefixLen);
        const content = rawLine.slice(prefixLen);
        for (let j = 0; j < remainingParents.length; j += 1) {
          const ch = prefix[j];
          if (ch === "-" || ch === " ") {
            const cur = remainingParents[j];
            if (cur !== undefined && cur > 0) remainingParents[j] = cur - 1;
          }
        }
        if (!prefix.includes("-")) {
          if (remainingNew > 0) remainingNew -= 1;
          if (prefix.includes("+") && currentFile !== null) {
            currentLines.push({
              location: `${locationPrefix}文件 ${currentFile} 第 ${String(currentLine)} 行`,
              text: content,
            });
          }
          currentLine += 1;
        }
      }
      continue;
    }

    if (rawLine.startsWith("diff --git ")) {
      flush();
      prefixLen = 0;
      const m = /^diff --git a\/.+ b\/(.+)$/.exec(rawLine);
      pendingNewFile = m?.[1] ?? null;
      continue;
    }
    if (rawLine.startsWith("diff --cc ")) {
      flush();
      prefixLen = 0;
      pendingNewFile = rawLine.slice("diff --cc ".length).trim();
      continue;
    }
    if (rawLine.startsWith("new file mode ") && pendingNewFile !== null) {
      currentFile = pendingNewFile;
      continue;
    }
    if (rawLine.startsWith("deleted file mode ")) {
      currentFile = null;
      pendingNewFile = null;
      continue;
    }
    if (rawLine.startsWith("+++ ")) {
      const target = rawLine.slice(4).trim();
      currentFile =
        target === "/dev/null"
          ? null
          : target.startsWith("b/")
            ? target.slice(2)
            : target;
      prefixLen = 0;
      continue;
    }
    if (rawLine.startsWith("--- ")) continue;

    const hunk = hunkRe.exec(rawLine);
    if (
      hunk?.[1] !== undefined &&
      hunk[2] !== undefined &&
      hunk[3] !== undefined
    ) {
      prefixLen = hunk[1].length - 1;
      remainingParents = [];
      for (const m of hunk[2].matchAll(/-(\d+)(?:,(\d+))?/g)) {
        remainingParents.push(m[2] !== undefined ? Number(m[2]) : 1);
      }
      currentLine = Number(hunk[3]);
      remainingNew = hunk[4] !== undefined ? Number(hunk[4]) : 1;
    }
  }

  flush();
  return files;
}

/**
 * 兼容导出：只提取新增行列表。
 */
export function parseDiffAddedLines(
  diffText: string,
  locationPrefix: string,
): readonly ScanSourceLine[] {
  return parseDiffEntries(diffText, locationPrefix).flatMap((f) => f.lines);
}

function captureCommand(
  bin: string,
  args: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(bin, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => stdoutChunks.push(c));
    child.stderr.on("data", (c: Buffer) => stderrChunks.push(c));
    child.on("error", (err: unknown) => {
      resolvePromise({ exitCode: 1, stdout: "", stderr: formatUnknownError(err) });
    });
    child.on("close", (code) => {
      resolvePromise({
        exitCode: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

function formatGitFailure(cmd: string, exitCode: number, stderr: string): string {
  const detail = stderr.trim().replace(/\r?\n/g, " | ").slice(0, 300);
  return detail.length > 0
    ? `${cmd} 执行失败（${detail}）`
    : `${cmd} 执行失败（退出码 ${String(exitCode)}）`;
}

/**
 * 核对 git 二进制确为 git（防止 ORCA_BOARD_REAL_GIT=/bin/true 空跑放行）。
 */
export async function verifyGitBinary(
  gitBin: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string | null> {
  const res = await captureCommand(gitBin, ["--version"], cwd, env);
  if (res.exitCode !== 0 || !/^git version\b/i.test(res.stdout.trim())) {
    return "指定的 git 可执行文件无效（--version 校验失败）";
  }
  return null;
}

export async function extractGitStagedFiles(params: {
  readonly gitBin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<
  | { readonly ok: true; readonly files: readonly ScanVirtualFile[] }
  | { readonly ok: false; readonly message: string }
> {
  const gitErr = await verifyGitBinary(params.gitBin, params.cwd, params.env);
  if (gitErr !== null) return { ok: false, message: gitErr };

  const res = await captureCommand(
    params.gitBin,
    [
      "-c",
      "core.quotepath=false",
      "-c",
      "diff.noprefix=false",
      "diff",
      "--cached",
      "-a",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--unified=0",
      "--no-renames",
    ],
    params.cwd,
    params.env,
  );
  if (res.exitCode !== 0) {
    return { ok: false, message: formatGitFailure("git diff --cached", res.exitCode, res.stderr) };
  }
  return { ok: true, files: parseDiffEntries(res.stdout, "") };
}

export async function extractGitCommitFiles(params: {
  readonly gitBin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly revArgs: readonly string[];
}): Promise<
  | { readonly ok: true; readonly files: readonly ScanVirtualFile[] }
  | { readonly ok: false; readonly message: string }
> {
  const nonce = randomBytes(16).toString("hex");
  const commitMarker = `\x1eORCA_COMMIT_${nonce}:`;
  const msgEndMarker = `\x1eORCA_MSG_END_${nonce}`;

  const res = await captureCommand(
    params.gitBin,
    [
      "-c",
      "core.quotepath=false",
      "-c",
      "diff.noprefix=false",
      "log",
      "-p",
      "-a",
      "--cc",
      "--root",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--unified=0",
      "--no-renames",
      `--format=${commitMarker}%H%n%an <%ae>%n%cn <%ce>%n%B${msgEndMarker}`,
      ...params.revArgs,
    ],
    params.cwd,
    params.env,
  );
  if (res.exitCode !== 0) {
    return { ok: false, message: formatGitFailure("git log", res.exitCode, res.stderr) };
  }

  const files: ScanVirtualFile[] = [];
  for (const chunk of res.stdout.split(commitMarker)) {
    if (chunk.length === 0) continue;
    const firstNl = chunk.indexOf("\n");
    if (firstNl === -1) continue;
    const shortSha = chunk.slice(0, firstNl).trim().slice(0, 8);
    const bodyAndDiff = chunk.slice(firstNl + 1);
    const msgEndIdx = bodyAndDiff.indexOf(msgEndMarker);
    if (msgEndIdx === -1) continue;

    const headerAndMsg = bodyAndDiff.slice(0, msgEndIdx).split("\n");
    const authorLine = headerAndMsg[0] ?? "";
    const committerLine = headerAndMsg[1] ?? "";
    const msgLines = headerAndMsg.slice(2);

    const metaLines: ScanSourceLine[] = [];
    if (authorLine.trim().length > 0) {
      metaLines.push({ location: `提交 ${shortSha}，作者`, text: authorLine });
    }
    if (committerLine.trim().length > 0) {
      metaLines.push({ location: `提交 ${shortSha}，提交者`, text: committerLine });
    }
    for (const [idx, msgLine] of msgLines.entries()) {
      if (msgLine.trim().length > 0) {
        metaLines.push({
          location: `提交 ${shortSha}，提交说明 第 ${String(idx + 1)} 行`,
          text: msgLine,
        });
      }
    }
    if (metaLines.length > 0) {
      files.push({ locationPrefix: `提交 ${shortSha} 元信息`, lines: metaLines });
    }

    const diffText = bodyAndDiff.slice(msgEndIdx + msgEndMarker.length);
    files.push(...parseDiffEntries(diffText, `提交 ${shortSha}，`));
  }
  return { ok: true, files };
}

/**
 * 提取一次 pre-push 涉及的全部待查内容：
 * - 按指定远端名收窄新分支范围（--remotes=<name>）；直接推网址时全扫；
 * - 附注标签扫标签自身（标签者与说明），并剥离指向目标（commit / blob / tree）。
 */
export async function extractPrePushFiles(params: {
  readonly updates: readonly PrePushUpdate[];
  readonly remoteName?: string;
  readonly gitBin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<
  | { readonly ok: true; readonly files: readonly ScanVirtualFile[] }
  | { readonly ok: false; readonly message: string }
> {
  const gitErr = await verifyGitBinary(params.gitBin, params.cwd, params.env);
  if (gitErr !== null) return { ok: false, message: gitErr };

  const remoteName = params.remoteName?.trim() ?? "";
  const isConfiguredRemote =
    remoteName.length > 0 &&
    (
      await captureCommand(
        params.gitBin,
        ["config", "--get", `remote.${remoteName}.url`],
        params.cwd,
        params.env,
      )
    ).exitCode === 0;

  const files: ScanVirtualFile[] = [];
  const seenRanges = new Set<string>();
  const seenObjects = new Set<string>();

  for (const u of params.updates) {
    if (isZeroSha(u.localSha)) continue;

    let targetSha = u.localSha;
    let objTypeRes = await captureCommand(
      params.gitBin,
      ["cat-file", "-t", targetSha],
      params.cwd,
      params.env,
    );
    if (objTypeRes.exitCode !== 0) {
      return {
        ok: false,
        message: formatGitFailure("git cat-file -t", objTypeRes.exitCode, objTypeRes.stderr),
      };
    }

    // 剥离附注标签（含多层标签），每层标签自身文本都要扫
    while (objTypeRes.stdout.trim() === "tag") {
      if (!seenObjects.has(targetSha)) {
        seenObjects.add(targetSha);
        const tagRes = await captureCommand(
          params.gitBin,
          ["cat-file", "tag", targetSha],
          params.cwd,
          params.env,
        );
        if (tagRes.exitCode !== 0) {
          return {
            ok: false,
            message: formatGitFailure("git cat-file tag", tagRes.exitCode, tagRes.stderr),
          };
        }
        const tagLines: ScanSourceLine[] = tagRes.stdout.split("\n").map((text, idx) => ({
          location: `标签 ${u.localRef}（${targetSha.slice(0, 8)}）第 ${String(idx + 1)} 行`,
          text,
        }));
        files.push({
          locationPrefix: `标签 ${u.localRef}（${targetSha.slice(0, 8)}）`,
          lines: tagLines,
        });
      }
      const peelRes = await captureCommand(
        params.gitBin,
        ["rev-parse", `${targetSha}^{}`],
        params.cwd,
        params.env,
      );
      if (peelRes.exitCode !== 0) {
        return {
          ok: false,
          message: formatGitFailure("git rev-parse", peelRes.exitCode, peelRes.stderr),
        };
      }
      const nextSha = peelRes.stdout.trim();
      if (nextSha === targetSha) break;
      targetSha = nextSha;
      objTypeRes = await captureCommand(
        params.gitBin,
        ["cat-file", "-t", targetSha],
        params.cwd,
        params.env,
      );
      if (objTypeRes.exitCode !== 0) {
        return {
          ok: false,
          message: formatGitFailure("git cat-file -t", objTypeRes.exitCode, objTypeRes.stderr),
        };
      }
    }

    const finalType = objTypeRes.stdout.trim();
    if (finalType === "blob") {
      if (!seenObjects.has(targetSha)) {
        seenObjects.add(targetSha);
        const blobRes = await captureCommand(
          params.gitBin,
          ["cat-file", "blob", targetSha],
          params.cwd,
          params.env,
        );
        if (blobRes.exitCode !== 0) {
          return {
            ok: false,
            message: formatGitFailure("git cat-file blob", blobRes.exitCode, blobRes.stderr),
          };
        }
        files.push({
          locationPrefix: `文件对象 ${u.localRef}（${targetSha.slice(0, 8)}）`,
          lines: blobRes.stdout.split("\n").map((text, idx) => ({
            location: `文件对象 ${u.localRef}（${targetSha.slice(0, 8)}）第 ${String(idx + 1)} 行`,
            text,
          })),
        });
      }
      continue;
    }

    if (finalType === "tree") {
      if (!seenObjects.has(targetSha)) {
        seenObjects.add(targetSha);
        const lsRes = await captureCommand(
          params.gitBin,
          ["ls-tree", "-r", "-z", targetSha],
          params.cwd,
          params.env,
        );
        if (lsRes.exitCode !== 0) {
          return {
            ok: false,
            message: formatGitFailure("git ls-tree", lsRes.exitCode, lsRes.stderr),
          };
        }
        for (const entry of lsRes.stdout.split("\0")) {
          if (entry.length === 0) continue;
          const tabIdx = entry.indexOf("\t");
          if (tabIdx === -1) continue;
          const metaParts = entry.slice(0, tabIdx).split(/\s+/);
          const blobSha = metaParts[2];
          const relPath = entry.slice(tabIdx + 1);
          if (metaParts[1] !== "blob" || blobSha === undefined) continue;
          const blobRes = await captureCommand(
            params.gitBin,
            ["cat-file", "blob", blobSha],
            params.cwd,
            params.env,
          );
          if (blobRes.exitCode !== 0) {
            return {
              ok: false,
              message: formatGitFailure("git cat-file blob", blobRes.exitCode, blobRes.stderr),
            };
          }
          files.push({
            relPath,
            locationPrefix: `目录对象 ${u.localRef}，文件 ${relPath}`,
            lines: blobRes.stdout.split("\n").map((text, idx) => ({
              location: `目录对象 ${u.localRef}，文件 ${relPath} 第 ${String(idx + 1)} 行`,
              text,
            })),
          });
        }
      }
      continue;
    }

    if (finalType !== "commit") {
      return { ok: false, message: `无法识别的 git 对象类型：${finalType}` };
    }

    const hasRemoteCommit =
      !isZeroSha(u.remoteSha) &&
      (
        await captureCommand(
          params.gitBin,
          ["cat-file", "-e", `${u.remoteSha}^{commit}`],
          params.cwd,
          params.env,
        )
      ).exitCode === 0;
    const revArgs: readonly string[] = isConfiguredRemote
      ? hasRemoteCommit
        ? [targetSha, "--not", u.remoteSha, `--remotes=${remoteName}`]
        : [targetSha, "--not", `--remotes=${remoteName}`]
      : hasRemoteCommit
        ? [`${u.remoteSha}..${targetSha}`]
        : [targetSha];
    const key = revArgs.join("\0");
    if (!seenRanges.has(key)) {
      seenRanges.add(key);
      const extracted = await extractGitCommitFiles({
        gitBin: params.gitBin,
        cwd: params.cwd,
        env: params.env,
        revArgs,
      });
      if (!extracted.ok) return extracted;
      files.push(...extracted.files);
    }
  }

  return { ok: true, files };
}

function toSafeRelPath(relPath: string): string {
  const parts = relPath
    .split(/[/\\]+/)
    .filter((p) => p.length > 0 && p !== "." && p !== "..");
  return parts.length > 0 ? parts.join("/") : "__unnamed__";
}

function isGitleaksControlRelPath(safeRel: string): boolean {
  const base = safeRel.split("/").at(-1);
  return (
    safeRel === ".gitleaksignore" ||
    safeRel === ".gitleaks.toml" ||
    base === ".gitleaksignore"
  );
}

function hasPathConflict(existing: ReadonlySet<string>, candidate: string): boolean {
  if (existing.has(candidate)) return true;
  for (const p of existing) {
    if (candidate.startsWith(`${p}/`) || p.startsWith(`${candidate}/`)) {
      return true;
    }
  }
  return false;
}

/**
 * 统一通过受控临时批次目录 + `gitleaks dir .` 扫描一批虚拟文件：
 * - 文件落盘在批次目录的精确仓库相对路径下，使 ^ 锚定路径规则生效，且不受 TMPDIR 路径片段影响；
 * - 绝不把 .gitleaksignore / .gitleaks.toml 落盘到批次根目录（改写为受控元文件照常扫内容）；
 * - 文件名清单另存一份元文件以命中私人词正则，同时保留精确来源位置与原文行距。
 */
export async function scanVirtualFilesWithGitleaks(params: {
  readonly files: readonly ScanVirtualFile[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin: string;
  readonly defaultConfigPath?: string;
  readonly privateConfigPath?: string;
  readonly timeoutMs?: number;
}): Promise<LinesScanResult> {
  if (!(await hasExecutableCommand(params.gitleaksBin, params.env))) {
    return { kind: "missing_binary" };
  }

  const scanRoot = await mkdtemp(join(tmpdir(), "orca-gl-scan-"));

  try {
    interface MaterializedFile {
      readonly safeRel: string;
      readonly locationPrefix: string;
      readonly lines: ScanSourceLine[];
    }

    const groupedByRel = new Map<string, MaterializedFile>();
    const metaFiles: MaterializedFile[] = [];
    const pathMetaLines: ScanSourceLine[] = [];

    for (const entry of params.files) {
      if (entry.relPath !== undefined) {
        pathMetaLines.push({
          location: `${entry.locationPrefix}（文件名）`,
          text: entry.relPath,
        });
      }

      const rawSafeRel =
        entry.relPath !== undefined ? toSafeRelPath(entry.relPath) : null;
      if (rawSafeRel === null || isGitleaksControlRelPath(rawSafeRel)) {
        metaFiles.push({
          safeRel: `__orca_meta__/m-${String(metaFiles.length)}.txt`,
          locationPrefix: entry.locationPrefix,
          lines: [...entry.lines],
        });
        continue;
      }

      const existing = groupedByRel.get(rawSafeRel);
      if (existing === undefined) {
        groupedByRel.set(rawSafeRel, {
          safeRel: rawSafeRel,
          locationPrefix: entry.locationPrefix,
          lines: [...entry.lines],
        });
      } else if (entry.lines.length > 0) {
        if (existing.lines.length > 0) {
          for (let k = 0; k < BLOCK_SEPARATOR_LINES; k += 1) {
            existing.lines.push({ location: "位置未知", text: "" });
          }
        }
        existing.lines.push(...entry.lines);
      }
    }

    if (pathMetaLines.length > 0) {
      metaFiles.push({
        safeRel: `__orca_meta__/paths-${String(metaFiles.length)}.txt`,
        locationPrefix: "文件路径清单",
        lines: pathMetaLines,
      });
    }

    const allFiles: MaterializedFile[] = [...groupedByRel.values(), ...metaFiles];

    if (allFiles.length === 0) {
      // 即使无待查文件，也跑一次空目录扫描以核对 gitleaks 二进制有效（挡 /bin/true）
      const probeDir = join(scanRoot, "empty");
      await mkdir(probeDir, { recursive: true });
      const probe = await spawnGitleaksProcess({
        subcommand: "dir",
        targetDir: probeDir,
        mode: "default",
        env: params.env,
        gitleaksBin: params.gitleaksBin,
        ...(params.defaultConfigPath !== undefined
          ? { configPath: params.defaultConfigPath }
          : {}),
        ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
      });
      if (probe.kind === "missing_binary") return { kind: "missing_binary" };
      if (probe.kind === "error") return { kind: "error", message: probe.message };
      return { kind: "clean" };
    }

    // 拆分批次以避免极少见的「文件 a 与目录 a/b 同在」路径冲突；绝大多数情况只有 1 个批次
    const batches: Array<{
      readonly usedPaths: Set<string>;
      readonly items: MaterializedFile[];
    }> = [];
    for (const file of allFiles) {
      let targetBatch = batches.find((b) => !hasPathConflict(b.usedPaths, file.safeRel));
      if (targetBatch === undefined) {
        targetBatch = { usedPaths: new Set<string>(), items: [] };
        batches.push(targetBatch);
      }
      targetBatch.usedPaths.add(file.safeRel);
      targetBatch.items.push(file);
    }

    const findings: string[] = [];
    const seen = new Set<string>();

    for (const [batchIdx, batch] of batches.entries()) {
      const batchDir = join(scanRoot, `b${String(batchIdx)}`);
      await mkdir(batchDir, { recursive: true });
      const fileMap = new Map<
        string,
        { readonly locationPrefix: string; readonly locate: (line: number | undefined) => string }
      >();

      for (const item of batch.items) {
        const targetPath = resolve(batchDir, item.safeRel);
        if (!targetPath.startsWith(`${batchDir}${sep}`)) {
          return { kind: "error", message: `非法扫描路径：${item.safeRel}` };
        }
        const payload = buildScanPayload(item.lines);
        await mkdir(dirname(targetPath), { recursive: true });
        await writeFile(targetPath, payload.buffer);
        fileMap.set(item.safeRel, {
          locationPrefix: item.locationPrefix,
          locate: payload.locate,
        });
      }

      const tasks: Array<
        Promise<{ readonly source: string; readonly outcome: GitleaksScanOutcome }>
      > = [
        spawnGitleaksProcess({
          subcommand: "dir",
          targetDir: batchDir,
          mode: "default",
          env: params.env,
          gitleaksBin: params.gitleaksBin,
          ...(params.defaultConfigPath !== undefined
            ? { configPath: params.defaultConfigPath }
            : {}),
          ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
        }).then((outcome) => ({ source: "默认密钥规则", outcome })),
      ];

      if (params.privateConfigPath !== undefined) {
        tasks.push(
          spawnGitleaksProcess({
            subcommand: "dir",
            targetDir: batchDir,
            mode: "private",
            configPath: params.privateConfigPath,
            env: params.env,
            gitleaksBin: params.gitleaksBin,
            ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
          }).then((outcome) => ({ source: "本机私人词规则", outcome })),
        );
      }

      const results = await Promise.all(tasks);
      for (const { source, outcome } of results) {
        if (outcome.kind === "clean") continue;
        if (outcome.kind === "missing_binary") return { kind: "missing_binary" };
        if (outcome.kind === "error") {
          return { kind: "error", message: `${source}扫描失败（${outcome.message}）` };
        }
        for (const f of outcome.findings) {
          const desc =
            f.Description !== undefined && f.Description.trim().length > 0
              ? `（${f.Description.trim()}）`
              : "";
          const normFile =
            f.File !== undefined ? f.File.replace(/^\.\//, "") : undefined;
          const mapped = normFile !== undefined ? fileMap.get(normFile) : undefined;
          const loc =
            mapped !== undefined
              ? f.StartLine !== undefined && f.StartLine > 0
                ? mapped.locate(f.StartLine)
                : `${mapped.locationPrefix}（路径命中）`
              : "位置未知";
          const line = `- [${source}] 规则 ${f.RuleID}${desc}，位置：${loc}（匹配内容已打码）`;
          if (!seen.has(line)) {
            seen.add(line);
            findings.push(line);
          }
        }
      }
    }

    return findings.length > 0 ? { kind: "leaks", findings } : { kind: "clean" };
  } finally {
    await rm(scanRoot, { recursive: true, force: true });
  }
}

export function scanLinesWithGitleaks(params: {
  readonly lines: readonly ScanSourceLine[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin: string;
  readonly defaultConfigPath?: string;
  readonly privateConfigPath?: string;
  readonly timeoutMs?: number;
}): Promise<LinesScanResult> {
  return scanVirtualFilesWithGitleaks({
    files:
      params.lines.length > 0
        ? [{ locationPrefix: "文本", lines: params.lines }]
        : [],
    env: params.env,
    gitleaksBin: params.gitleaksBin,
    ...(params.defaultConfigPath !== undefined
      ? { defaultConfigPath: params.defaultConfigPath }
      : {}),
    ...(params.privateConfigPath !== undefined
      ? { privateConfigPath: params.privateConfigPath }
      : {}),
    ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
  });
}

export async function readStreamToBuffer(
  stream: NodeJS.ReadableStream,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * 供 .githooks/pre-commit、.githooks/pre-push、.github/workflows/secrets.yml 统一调用的 CLI 入口。
 */
async function runScanGitCli(args: readonly string[]): Promise<number> {
  let mode: "staged" | "pre-push" | "all" | null = null;
  let configPath: string | undefined;
  let usePrivate = false;
  let remoteName: string | undefined;

  for (let i = 0; i < args.length; ) {
    const arg = args[i];
    if (arg === "--") {
      remoteName = args[i + 1];
      break;
    }
    if (arg === "--staged") {
      mode = "staged";
      i += 1;
    } else if (arg === "--pre-push") {
      mode = "pre-push";
      i += 1;
    } else if (arg === "--all") {
      mode = "all";
      i += 1;
    } else if (arg === "--private") {
      usePrivate = true;
      i += 1;
    } else if (arg === "--config" && args[i + 1] !== undefined) {
      configPath = resolve(args[i + 1] ?? "");
      i += 2;
    } else {
      process.stderr.write(`未知参数：${arg ?? ""}\n`);
      return 1;
    }
  }

  if (mode === null) {
    process.stderr.write(
      "用法：node tools/guard-shared.ts scan-git --staged|--pre-push|--all [--config <path>] [--private] [-- <remote>]\n",
    );
    return 1;
  }

  const env = process.env;
  const cwd = process.cwd();
  const homeDir = env["HOME"] ?? homedir();
  const gitleaksFromEnv = env["ORCA_BOARD_GITLEAKS_BIN"]?.trim();
  const gitleaksBin =
    gitleaksFromEnv !== undefined && gitleaksFromEnv.length > 0
      ? gitleaksFromEnv
      : "gitleaks";

  if (!(await hasExecutableCommand(gitleaksBin, env))) {
    process.stderr.write("没装 gitleaks，先跑 tools/install-gitleaks.sh\n");
    return 1;
  }

  let privateConfigPath: string | undefined;
  if (usePrivate) {
    const candidate = resolvePrivateConfigPath(env, homeDir);
    const err = await checkPrivateConfigReadable(candidate);
    if (err !== null) {
      process.stderr.write(
        `缺本机私人词配置：${redactHomePrefix(candidate, homeDir)}（${err}，见 docs/privacy-words.md）\n`,
      );
      return 1;
    }
    privateConfigPath = candidate;
  }

  const realGit = await findRealBinary({
    binaryName: "git",
    env,
    shimEnvVar: "ORCA_BOARD_GIT_SHIM",
    realEnvVar: "ORCA_BOARD_REAL_GIT",
    selfPaths: [
      join(SELF_SCRIPT_DIR, "check-git-push.ts"),
      join(SELF_SCRIPT_DIR, "git-push-shim.sh"),
    ],
    wrapperMarkers: ["check-git-push.ts", "git-push-shim.sh"],
  });
  if (realGit === null) {
    process.stderr.write("未找到 git 可执行文件，无法扫描，已拦下。\n");
    return 1;
  }

  let extracted:
    | { readonly ok: true; readonly files: readonly ScanVirtualFile[] }
    | { readonly ok: false; readonly message: string };
  if (mode === "staged") {
    extracted = await extractGitStagedFiles({ gitBin: realGit, cwd, env });
  } else if (mode === "all") {
    const gitErr = await verifyGitBinary(realGit, cwd, env);
    extracted =
      gitErr !== null
        ? { ok: false, message: gitErr }
        : await extractGitCommitFiles({
            gitBin: realGit,
            cwd,
            env,
            revArgs: ["--all"],
          });
  } else {
    const stdinText = (await readStreamToBuffer(process.stdin)).toString("utf8");
    let updates: readonly PrePushUpdate[];
    try {
      updates = parsePrePushUpdates(stdinText);
    } catch (err: unknown) {
      process.stderr.write(`扫描失败：${formatUnknownError(err)}\n`);
      return 1;
    }
    extracted = await extractPrePushFiles({
      updates,
      gitBin: realGit,
      cwd,
      env,
      ...(remoteName !== undefined ? { remoteName } : {}),
    });
  }

  if (!extracted.ok) {
    process.stderr.write(`扫描失败：${extracted.message}\n`);
    return 1;
  }

  const outcome = await scanVirtualFilesWithGitleaks({
    files: extracted.files,
    env,
    gitleaksBin,
    timeoutMs: DEFAULT_GIT_GITLEAKS_TIMEOUT_MS,
    ...(configPath !== undefined ? { defaultConfigPath: configPath } : {}),
    ...(privateConfigPath !== undefined ? { privateConfigPath } : {}),
  });

  if (outcome.kind === "clean") return 0;
  if (outcome.kind === "missing_binary") {
    process.stderr.write("没装 gitleaks，先跑 tools/install-gitleaks.sh\n");
    return 1;
  }
  if (outcome.kind === "error") {
    process.stderr.write(`扫描失败：${outcome.message}，不能查就不放行。\n`);
    return 1;
  }
  process.stderr.write(
    [
      `gitleaks 检出 ${String(outcome.findings.length)} 处疑似密钥或隐私，请修改后再试：`,
      ...outcome.findings,
      "",
    ].join("\n"),
  );
  return 1;
}

const entryArg = process.argv[1];
if (
  entryArg !== undefined &&
  realpathSync(SELF_SCRIPT_PATH) === realpathSync(entryArg)
) {
  const [subcmd, ...rest] = process.argv.slice(2);
  if (subcmd !== "scan-git") {
    process.stderr.write(
      "用法：node tools/guard-shared.ts scan-git --staged|--pre-push|--all [--config <path>] [--private] [-- <remote>]\n",
    );
    process.exitCode = 1;
  } else {
    runScanGitCli(rest)
      .then((code) => {
        process.exitCode = code;
      })
      .catch((err: unknown) => {
        process.stderr.write(`防泄露扫描执行失败：${formatUnknownError(err)}\n`);
        process.exitCode = 1;
      });
  }
}
