import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, readFile, realpath, stat } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { z } from "zod";
import { parseJson } from "../src/parse-json.ts";

export const DEFAULT_GITLEAKS_CONFIG_TOML = "[extend]\nuseDefault = true\n";
export const GITLEAKS_LEAK_EXIT_CODE = 2;
export const DEFAULT_GITLEAKS_TIMEOUT_MS = 20_000;
export const MAX_WRAPPER_DEPTH = 4;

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
 * 解析本机私人词配置路径，规则与 .githooks/lib.sh 一致。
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
 * 调用 gitleaks 执行扫描（支持 stdin 与 git 子命令），并用 Zod 校验 JSON 报告。
 */
export function runGitleaksProcess(params: {
  readonly subcommand: "stdin" | "git";
  readonly mode: "default" | "private";
  readonly configPath?: string;
  readonly extraArgs?: readonly string[];
  readonly trailingArgs?: readonly string[];
  readonly input?: Buffer;
  readonly cwd?: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin?: string;
  readonly timeoutMs?: number;
}): Promise<GitleaksScanOutcome> {
  const args = [
    params.subcommand,
    "--redact",
    "--no-banner",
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
    childEnv["GITLEAKS_CONFIG_TOML"] = DEFAULT_GITLEAKS_CONFIG_TOML;
  } else if (params.configPath !== undefined && params.configPath.length > 0) {
    args.push("--config", params.configPath);
  } else {
    return Promise.resolve({ kind: "error", message: "缺少本机私人词配置路径" });
  }

  if (params.extraArgs !== undefined) args.push(...params.extraArgs);
  if (params.trailingArgs !== undefined) args.push(...params.trailingArgs);

  const timeoutMs = params.timeoutMs ?? DEFAULT_GITLEAKS_TIMEOUT_MS;

  return new Promise<GitleaksScanOutcome>((resolvePromise) => {
    let settled = false;
    const finish = (outcome: GitleaksScanOutcome): void => {
      if (!settled) {
        settled = true;
        resolvePromise(outcome);
      }
    };

    const child = spawn(params.gitleaksBin ?? "gitleaks", args, {
      ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
      env: childEnv,
      stdio: [params.input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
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

    if (params.input !== undefined && child.stdin !== null) {
      child.stdin.on("error", () => {
        // 子进程提前退出时忽略 EPIPE
      });
      child.stdin.end(params.input);
    }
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
