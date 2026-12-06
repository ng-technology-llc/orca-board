import { spawn } from "node:child_process";
import { constants as fsConstants, realpathSync } from "node:fs";
import { access, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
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
const COMMIT_MARKER = "\x1eORCA_COMMIT:";
const MSG_END_MARKER = "\x1eORCA_MSG_END";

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
 * 避免 gitleaks 规则因紧贴句号、逗号、括号或中文而漏检；
 * 原行照常保留，不影响含内部点/冒号的 JWT、邮箱或私人词。
 */
export function normalizeLineForScan(line: string): string {
  return line
    .replace(/(?<![A-Za-z0-9_-])\.|\.(?![A-Za-z0-9_-])/g, " . ")
    .replace(/[,()[\]{}:!?<>]/g, " $& ")
    .replace(/([\x21-\x7e])(\P{ASCII})/gu, "$1 $2")
    .replace(/(\P{ASCII})([\x21-\x7e])/gu, "$1 $2");
}

/**
 * 把待查行拼成喂给 gitleaks stdin 的缓冲，同时附带标点规整副本并保留精确来源位置。
 */
export function buildScanPayload(lines: readonly ScanSourceLine[]): {
  readonly buffer: Buffer;
  readonly locate: (line: number | undefined) => string;
} {
  const outLines: string[] = [];
  const locations: string[] = [];
  for (const entry of lines) {
    const clean = entry.text.endsWith("\r") ? entry.text.slice(0, -1) : entry.text;
    if (clean.length === 0) continue;
    outLines.push(clean);
    locations.push(entry.location);
    const normalized = normalizeLineForScan(clean);
    if (normalized !== clean) {
      outLines.push(normalized);
      locations.push(entry.location);
    }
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
 * 全仓库唯一调用 gitleaks 的入口：
 * - 一律走 stdin（避免 gitleaks git 在 git 写 stderr 时静默返回 0）；
 * - 一律加 --ignore-gitleaks-allow（禁止行内放行标记）；
 * - 一律在空临时目录内执行（避免当前目录或目标仓库的 .gitleaksignore 生效）。
 */
export async function runGitleaksStdin(params: {
  readonly mode: "default" | "private";
  readonly configPath?: string;
  readonly input: Buffer;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin?: string;
  readonly timeoutMs?: number;
}): Promise<GitleaksScanOutcome> {
  const args = [
    "stdin",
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

  const emptyCwd = await mkdtemp(join(tmpdir(), "orca-gl-cwd-"));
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
        cwd: emptyCwd,
        env: childEnv,
        stdio: ["pipe", "pipe", "pipe"],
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

      child.stdout.on("data", (c: Buffer) => stdoutChunks.push(c));
      child.stderr.on("data", (c: Buffer) => stderrChunks.push(c));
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
        if (code === 0) {
          finish({ kind: "clean" });
          return;
        }
        if (code === GITLEAKS_LEAK_EXIT_CODE) {
          const stdoutText = Buffer.concat(stdoutChunks).toString("utf8").trim();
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

      child.stdin.on("error", () => {
        // 子进程提前退出时忽略 EPIPE
      });
      child.stdin.end(params.input);
    });
  } finally {
    await rm(emptyCwd, { recursive: true, force: true });
  }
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
 * 从 unified diff / combined merge diff 中仅提取新增行并还原精确文件名与行号（不扫删除行）。
 */
export function parseDiffAddedLines(
  diffText: string,
  locationPrefix: string,
): readonly ScanSourceLine[] {
  const lines: ScanSourceLine[] = [];
  let currentFile: string | null = null;
  let currentLine = 0;
  let prefixLen = 0;

  for (const rawLine of diffText.split("\n")) {
    if (rawLine.startsWith("diff --git ") || rawLine.startsWith("diff --cc ")) {
      currentFile = null;
      prefixLen = 0;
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

    const hunk = /^(@{2,})\s.*?\+(\d+)(?:,\d+)?\s+\1/.exec(rawLine);
    if (hunk?.[1] !== undefined && hunk[2] !== undefined) {
      prefixLen = hunk[1].length - 1;
      currentLine = Number(hunk[2]);
      continue;
    }

    if (currentFile === null || prefixLen <= 0) continue;
    if (rawLine === "\\ No newline at end of file") continue;
    if (rawLine.length < prefixLen) continue;

    const prefix = rawLine.slice(0, prefixLen);
    const content = rawLine.slice(prefixLen);
    if (prefix.includes("+")) {
      lines.push({
        location: `${locationPrefix}文件 ${currentFile} 第 ${String(currentLine)} 行`,
        text: content,
      });
      currentLine += 1;
    } else if (!prefix.includes("-")) {
      currentLine += 1;
    }
  }
  return lines;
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

export async function extractGitStagedLines(params: {
  readonly gitBin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<
  | { readonly ok: true; readonly lines: readonly ScanSourceLine[] }
  | { readonly ok: false; readonly message: string }
> {
  const res = await captureCommand(
    params.gitBin,
    [
      "-c",
      "core.quotepath=false",
      "-c",
      "diff.noprefix=false",
      "diff",
      "--cached",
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
  return { ok: true, lines: parseDiffAddedLines(res.stdout, "") };
}

export async function extractGitCommitLines(params: {
  readonly gitBin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly revArgs: readonly string[];
}): Promise<
  | { readonly ok: true; readonly lines: readonly ScanSourceLine[] }
  | { readonly ok: false; readonly message: string }
> {
  const res = await captureCommand(
    params.gitBin,
    [
      "-c",
      "core.quotepath=false",
      "-c",
      "diff.noprefix=false",
      "log",
      "-p",
      "--cc",
      "--root",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--unified=0",
      "--no-renames",
      `--format=${COMMIT_MARKER}%H%n%B${MSG_END_MARKER}`,
      ...params.revArgs,
    ],
    params.cwd,
    params.env,
  );
  if (res.exitCode !== 0) {
    return { ok: false, message: formatGitFailure("git log", res.exitCode, res.stderr) };
  }

  const lines: ScanSourceLine[] = [];
  for (const chunk of res.stdout.split(COMMIT_MARKER)) {
    if (chunk.length === 0) continue;
    const firstNl = chunk.indexOf("\n");
    if (firstNl === -1) continue;
    const shortSha = chunk.slice(0, firstNl).trim().slice(0, 8);
    const bodyAndDiff = chunk.slice(firstNl + 1);
    const msgEndIdx = bodyAndDiff.indexOf(MSG_END_MARKER);
    if (msgEndIdx === -1) continue;

    const msgText = bodyAndDiff.slice(0, msgEndIdx);
    const diffText = bodyAndDiff.slice(msgEndIdx + MSG_END_MARKER.length);
    for (const [idx, msgLine] of msgText.split("\n").entries()) {
      if (msgLine.trim().length > 0) {
        lines.push({
          location: `提交 ${shortSha}，提交说明 第 ${String(idx + 1)} 行`,
          text: msgLine,
        });
      }
    }
    lines.push(...parseDiffAddedLines(diffText, `提交 ${shortSha}，`));
  }
  return { ok: true, lines };
}

/**
 * 统一对一批带来源位置的文本行跑默认规则（可选仓库配置）和可选私人词规则。
 */
export async function scanLinesWithGitleaks(params: {
  readonly lines: readonly ScanSourceLine[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin: string;
  readonly defaultConfigPath?: string;
  readonly privateConfigPath?: string;
  readonly timeoutMs?: number;
}): Promise<LinesScanResult> {
  if (!(await hasExecutableCommand(params.gitleaksBin, params.env))) {
    return { kind: "missing_binary" };
  }

  const payload = buildScanPayload(params.lines);
  if (payload.buffer.length === 0) return { kind: "clean" };

  const tasks: Array<
    Promise<{ readonly source: string; readonly outcome: GitleaksScanOutcome }>
  > = [
    runGitleaksStdin({
      mode: "default",
      input: payload.buffer,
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
      runGitleaksStdin({
        mode: "private",
        configPath: params.privateConfigPath,
        input: payload.buffer,
        env: params.env,
        gitleaksBin: params.gitleaksBin,
        ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
      }).then((outcome) => ({ source: "本机私人词规则", outcome })),
    );
  }

  const results = await Promise.all(tasks);
  const findings: string[] = [];
  const seen = new Set<string>();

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
      const line = `- [${source}] 规则 ${f.RuleID}${desc}，位置：${payload.locate(f.StartLine)}（匹配内容已打码）`;
      if (!seen.has(line)) {
        seen.add(line);
        findings.push(line);
      }
    }
  }

  return findings.length > 0 ? { kind: "leaks", findings } : { kind: "clean" };
}

/**
 * 解析 pre-push 钩子输入的每个引用更新对应的 git log 范围参数列表。
 */
export async function resolvePrePushRevArgsList(params: {
  readonly updates: readonly PrePushUpdate[];
  readonly gitBin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<ReadonlyArray<readonly string[]>> {
  const ranges: Array<readonly string[]> = [];
  const seen = new Set<string>();
  for (const u of params.updates) {
    if (isZeroSha(u.localSha)) continue;
    const hasRemoteLocally =
      !isZeroSha(u.remoteSha) &&
      (
        await captureCommand(
          params.gitBin,
          ["cat-file", "-e", `${u.remoteSha}^{commit}`],
          params.cwd,
          params.env,
        )
      ).exitCode === 0;
    const revArgs: readonly string[] = hasRemoteLocally
      ? [`${u.remoteSha}..${u.localSha}`]
      : [u.localSha, "--not", "--remotes"];
    const key = revArgs.join("\0");
    if (!seen.has(key)) {
      seen.add(key);
      ranges.push(revArgs);
    }
  }
  return ranges;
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

  for (let i = 0; i < args.length; ) {
    const arg = args[i];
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
    process.stderr.write("用法：node tools/guard-shared.ts scan-git --staged|--pre-push|--all [--config <path>] [--private]\n");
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

  const lines: ScanSourceLine[] = [];
  if (mode === "staged") {
    const extracted = await extractGitStagedLines({ gitBin: realGit, cwd, env });
    if (!extracted.ok) {
      process.stderr.write(`扫描失败：${extracted.message}\n`);
      return 1;
    }
    lines.push(...extracted.lines);
  } else if (mode === "all") {
    const extracted = await extractGitCommitLines({
      gitBin: realGit,
      cwd,
      env,
      revArgs: ["--all"],
    });
    if (!extracted.ok) {
      process.stderr.write(`扫描失败：${extracted.message}\n`);
      return 1;
    }
    lines.push(...extracted.lines);
  } else {
    const stdinText = (await readStreamToBuffer(process.stdin)).toString("utf8");
    let updates: readonly PrePushUpdate[];
    try {
      updates = parsePrePushUpdates(stdinText);
    } catch (err: unknown) {
      process.stderr.write(`扫描失败：${formatUnknownError(err)}\n`);
      return 1;
    }
    const revArgsList = await resolvePrePushRevArgsList({
      updates,
      gitBin: realGit,
      cwd,
      env,
    });
    for (const revArgs of revArgsList) {
      const extracted = await extractGitCommitLines({
        gitBin: realGit,
        cwd,
        env,
        revArgs,
      });
      if (!extracted.ok) {
        process.stderr.write(`扫描失败：${extracted.message}\n`);
        return 1;
      }
      lines.push(...extracted.lines);
    }
  }

  const outcome = await scanLinesWithGitleaks({
    lines,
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
    process.stderr.write("用法：node tools/guard-shared.ts scan-git --staged|--pre-push|--all [--config <path>] [--private]\n");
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
