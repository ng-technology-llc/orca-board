import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  ArgvSchema,
  checkPrivateConfigReadable,
  findRealBinary,
  formatUnknownError,
  hasExecutableCommand,
  isExecutableFile,
  MAX_WRAPPER_DEPTH,
  readStreamToBuffer,
  redactHomePrefix,
  resolvePrivateConfigPath,
  runGitleaksProcess,
} from "./guard-shared.ts";

const GITLEAKS_GIT_TIMEOUT_MS = 60_000;
const SELF_SCRIPT_PATH = fileURLToPath(import.meta.url);
const SELF_SCRIPT_DIR = dirname(SELF_SCRIPT_PATH);
const SHIM_SCRIPT_PATH = join(SELF_SCRIPT_DIR, "git-push-shim.sh");
const HOOKS_DIR_PATH = join(SELF_SCRIPT_DIR, "git-push-hooks");
const HOOK_SCRIPT_PATH = join(HOOKS_DIR_PATH, "pre-push");
const INTERNAL_HOOK_FLAG = "--orca-pre-push-hook";

const GIT_GLOBAL_VALUE_FLAGS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
]);

const GIT_GLOBAL_EXIT_FLAGS = new Set([
  "-v",
  "--version",
  "-h",
  "--help",
  "--html-path",
  "--man-path",
  "--info-path",
  "--exec-path",
]);

const GitShaSchema = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/i);

export const PrePushUpdateSchema = z.object({
  localRef: z.string().min(1),
  localSha: GitShaSchema,
  remoteRef: z.string().min(1),
  remoteSha: GitShaSchema,
});

export type PrePushUpdate = z.infer<typeof PrePushUpdateSchema>;

export type GitCommandPlan =
  | { readonly kind: "passthrough" }
  | {
      readonly kind: "push";
      readonly globalArgs: readonly string[];
      readonly sanitizedPushArgs: readonly string[];
      readonly skipRepoHook: boolean;
    };

export interface RunOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly cwd?: string;
  readonly gitleaksBin?: string;
  readonly stdinBytes?: Buffer;
  readonly writeStderr?: (text: string) => void;
}

export function isZeroSha(sha: string): boolean {
  return /^0+$/.test(sha);
}

/**
 * 解析 git 参数：识别是否为 push（排除 --help/-h），并处理 --no-verify 使其不绕过防泄露检查。
 */
export function analyzeGitArgs(rawArgs: readonly string[]): GitCommandPlan {
  const args = ArgvSchema.parse(rawArgs);
  let subcommandIndex = -1;

  for (let i = 0; i < args.length; ) {
    const arg = args[i];
    if (arg === undefined || arg === "--" || GIT_GLOBAL_EXIT_FLAGS.has(arg)) {
      break;
    }
    if (GIT_GLOBAL_VALUE_FLAGS.has(arg)) {
      i += 2;
      continue;
    }
    if (arg.startsWith("-")) {
      i += 1;
      continue;
    }
    subcommandIndex = i;
    break;
  }

  if (subcommandIndex === -1 || args[subcommandIndex] !== "push") {
    return { kind: "passthrough" };
  }

  const sanitizedPushArgs: string[] = [];
  let skipRepoHook = false;
  let afterDoubleDash = false;

  for (const arg of args.slice(subcommandIndex + 1)) {
    if (!afterDoubleDash) {
      if (arg === "--") {
        afterDoubleDash = true;
        sanitizedPushArgs.push(arg);
        continue;
      }
      if (arg === "-h" || arg === "--help") return { kind: "passthrough" };
      if (arg === "--no-verify") {
        skipRepoHook = true;
        continue;
      }
      if (arg === "--verify") skipRepoHook = false;
    }
    sanitizedPushArgs.push(arg);
  }

  return {
    kind: "push",
    globalArgs: args.slice(0, subcommandIndex),
    sanitizedPushArgs,
    skipRepoHook,
  };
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
 * 从 GIT_CONFIG_PARAMETERS 中移除为 push 临时注入的 core.hooksPath 项。
 */
export function stripInjectedHooksPathParam(
  rawParams: string | undefined,
  injectedHooksDir: string,
): string | undefined {
  if (rawParams === undefined || rawParams.length === 0) return undefined;
  const token = `'core.hooksPath'='${injectedHooksDir.replaceAll("'", "'\\''")}'`;
  let cleaned = rawParams;
  if (cleaned === token) cleaned = "";
  else if (cleaned.endsWith(` ${token}`)) cleaned = cleaned.slice(0, -(token.length + 1));
  else if (cleaned.startsWith(`${token} `)) cleaned = cleaned.slice(token.length + 1);
  else cleaned = cleaned.replace(` ${token} `, " ");
  const trimmed = cleaned.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * 查找真 git：优先 ORCA_BOARD_REAL_GIT，否则在 PATH 中跳过替身自身找下一个可执行 git。
 */
export async function findRealGitBinary(params: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly selfPaths?: readonly string[];
}): Promise<string | null> {
  return findRealBinary({
    binaryName: "git",
    env: params.env,
    shimEnvVar: "ORCA_BOARD_GIT_SHIM",
    realEnvVar: "ORCA_BOARD_REAL_GIT",
    selfPaths: params.selfPaths ?? [SELF_SCRIPT_PATH, SHIM_SCRIPT_PATH],
    wrapperMarkers: [basename(SELF_SCRIPT_PATH), basename(SHIM_SCRIPT_PATH)],
  });
}

function resolveEnvContext(options?: RunOptions): {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
  readonly cwd: string;
  readonly gitleaksBin: string;
  readonly writeStderr: (text: string) => void;
} {
  const env = options?.env ?? process.env;
  const gitleaksFromEnv = env["ORCA_BOARD_GITLEAKS_BIN"]?.trim();
  return {
    env,
    homeDir: options?.homeDir ?? env["HOME"] ?? homedir(),
    cwd: options?.cwd ?? process.cwd(),
    gitleaksBin:
      options?.gitleaksBin ??
      (gitleaksFromEnv !== undefined && gitleaksFromEnv.length > 0
        ? gitleaksFromEnv
        : "gitleaks"),
    writeStderr:
      options?.writeStderr ??
      ((text: string) => {
        process.stderr.write(text);
      }),
  };
}

async function checkPrerequisites(ctx: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
  readonly gitleaksBin: string;
}): Promise<
  | { readonly ok: true; readonly privateConfigPath: string }
  | { readonly ok: false; readonly reason: string }
> {
  if (!(await hasExecutableCommand(ctx.gitleaksBin, ctx.env))) {
    return {
      ok: false,
      reason:
        "已拦下 git push：未找到 gitleaks，无法检查密钥和隐私。请先运行 tools/install-gitleaks.sh 安装后再推。",
    };
  }
  const privateConfigPath = resolvePrivateConfigPath(ctx.env, ctx.homeDir);
  const err = await checkPrivateConfigReadable(privateConfigPath);
  if (err !== null) {
    const shown = redactHomePrefix(privateConfigPath, ctx.homeDir);
    return {
      ok: false,
      reason: `已拦下 git push：缺本机私人词配置（${shown}：${err}），无法检查隐私。请按 docs/privacy-words.md 配置后再推。`,
    };
  }
  return { ok: true, privateConfigPath };
}

function captureStdout(
  bin: string,
  args: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly exitCode: number; readonly stdout: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(bin, args, { cwd, env, stdio: ["ignore", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => chunks.push(c));
    child.on("error", () => {
      resolvePromise({ exitCode: 1, stdout: "" });
    });
    child.on("close", (code) => {
      resolvePromise({ exitCode: code ?? 1, stdout: Buffer.concat(chunks).toString("utf8") });
    });
  });
}

function spawnInherited(
  bin: string,
  args: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  stdinBytes?: Buffer,
): Promise<number> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(bin, args, {
      cwd,
      env,
      stdio: [stdinBytes === undefined ? "inherit" : "pipe", "inherit", "inherit"],
    });
    child.on("error", rejectPromise);
    child.on("close", (code, signal) => {
      resolvePromise(signal !== null ? 128 : (code ?? 1));
    });
    if (stdinBytes !== undefined && child.stdin !== null) {
      child.stdin.on("error", () => {
        // 子进程提前退出时忽略 EPIPE
      });
      child.stdin.end(stdinBytes);
    }
  });
}

/**
 * 替身完整入口：非 push 直接透传真 git；push 先验前置条件，再注入 pre-push 钩子并保留仓库原钩子。
 */
export async function runGitWrapper(
  args: readonly string[],
  options?: RunOptions,
): Promise<number> {
  const ctx = resolveEnvContext(options);
  const depth = Number(ctx.env["ORCA_BOARD_GIT_DEPTH"] ?? "0");
  if (Number.isFinite(depth) && depth >= MAX_WRAPPER_DEPTH) {
    ctx.writeStderr(
      "git 防泄露替身检测到递归调用，已中止。请检查 ~/.local/bin/git 或设置 ORCA_BOARD_REAL_GIT 指向真 git。\n",
    );
    return 1;
  }

  const plan = analyzeGitArgs(args);
  const realGit = await findRealGitBinary({ env: ctx.env });
  if (realGit === null) {
    ctx.writeStderr("未在 PATH 中找到真正的 git 可执行文件（或 ORCA_BOARD_REAL_GIT 无效）。\n");
    return 127;
  }

  const nextDepth = String(Number.isFinite(depth) ? depth + 1 : 1);
  if (plan.kind === "passthrough") {
    return spawnInherited(realGit, args, ctx.cwd, {
      ...ctx.env,
      ORCA_BOARD_GIT_DEPTH: nextDepth,
    });
  }

  const prereq = await checkPrerequisites(ctx);
  if (!prereq.ok) {
    ctx.writeStderr(`${prereq.reason}\n`);
    return 1;
  }

  const hookLookup = await captureStdout(
    realGit,
    [...plan.globalArgs, "rev-parse", "--path-format=absolute", "--git-path", "hooks/pre-push"],
    ctx.cwd,
    ctx.env,
  );
  const origHookPath =
    hookLookup.exitCode === 0 ? hookLookup.stdout.trim() : "";

  return spawnInherited(
    realGit,
    [...plan.globalArgs, "-c", `core.hooksPath=${HOOKS_DIR_PATH}`, "push", ...plan.sanitizedPushArgs],
    ctx.cwd,
    {
      ...ctx.env,
      ORCA_BOARD_GIT_DEPTH: nextDepth,
      ORCA_BOARD_NODE_BIN: process.execPath,
      ORCA_BOARD_REAL_GIT: realGit,
      ORCA_BOARD_GITLEAKS_BIN: ctx.gitleaksBin,
      ORCA_BOARD_INJECTED_HOOKS_DIR: HOOKS_DIR_PATH,
      ORCA_BOARD_ORIG_PRE_PUSH_HOOK: origHookPath,
      ORCA_BOARD_PUSH_SKIP_REPO_HOOK: plan.skipRepoHook ? "1" : "0",
    },
  );
}

/**
 * 注入的 pre-push 钩子入口：按与 .githooks/pre-push 相同的提交范围扫两遍 gitleaks，通过后串联仓库原钩子。
 */
export async function runPrePushHook(
  hookArgs: readonly string[],
  options?: RunOptions,
): Promise<number> {
  const ctx = resolveEnvContext(options);
  const prereq = await checkPrerequisites(ctx);
  if (!prereq.ok) {
    ctx.writeStderr(`${prereq.reason}\n`);
    return 1;
  }

  const stdinBytes = options?.stdinBytes ?? (await readStreamToBuffer(process.stdin));
  let updates: readonly PrePushUpdate[];
  try {
    updates = parsePrePushUpdates(stdinBytes.toString("utf8"));
  } catch (err: unknown) {
    ctx.writeStderr(`已拦下 git push：${formatUnknownError(err)}，不能查就不推。\n`);
    return 1;
  }

  const realGit = (await findRealGitBinary({ env: ctx.env })) ?? "git";
  const logOptsList: string[] = [];
  const seenRanges = new Set<string>();
  for (const u of updates) {
    if (isZeroSha(u.localSha)) continue;
    const hasRemoteLocally =
      !isZeroSha(u.remoteSha) &&
      (await captureStdout(realGit, ["cat-file", "-e", `${u.remoteSha}^{commit}`], ctx.cwd, ctx.env))
        .exitCode === 0;
    const logOpts = hasRemoteLocally
      ? `${u.remoteSha}..${u.localSha}`
      : `${u.localSha} --not --remotes`;
    if (!seenRanges.has(logOpts)) {
      seenRanges.add(logOpts);
      logOptsList.push(logOpts);
    }
  }

  const findings: string[] = [];
  const seenFindings = new Set<string>();
  for (const logOpts of logOptsList) {
    const [defaultOutcome, privateOutcome] = await Promise.all([
      runGitleaksProcess({
        subcommand: "git",
        mode: "default",
        env: ctx.env,
        cwd: ctx.cwd,
        extraArgs: [`--log-opts=${logOpts}`],
        trailingArgs: ["."],
        gitleaksBin: ctx.gitleaksBin,
        timeoutMs: GITLEAKS_GIT_TIMEOUT_MS,
      }),
      runGitleaksProcess({
        subcommand: "git",
        mode: "private",
        configPath: prereq.privateConfigPath,
        env: ctx.env,
        cwd: ctx.cwd,
        extraArgs: [`--log-opts=${logOpts}`],
        trailingArgs: ["."],
        gitleaksBin: ctx.gitleaksBin,
        timeoutMs: GITLEAKS_GIT_TIMEOUT_MS,
      }),
    ]);

    for (const [source, outcome] of [
      ["默认密钥规则", defaultOutcome],
      ["本机私人词规则", privateOutcome],
    ] as const) {
      if (outcome.kind === "clean") continue;
      if (outcome.kind === "missing_binary") {
        ctx.writeStderr(
          "已拦下 git push：未找到 gitleaks，无法检查密钥和隐私。请先运行 tools/install-gitleaks.sh 安装后再推。\n",
        );
        return 1;
      }
      if (outcome.kind === "error") {
        ctx.writeStderr(`已拦下 git push：${source}扫描失败（${outcome.message}），不能查就不推。\n`);
        return 1;
      }
      for (const f of outcome.findings) {
        const desc = f.Description?.trim() ? `（${f.Description.trim()}）` : "";
        const commitPart = f.Commit ? `，提交 ${f.Commit.slice(0, 8)}` : "";
        const filePart = f.File ? `，文件 ${f.File}` : "";
        const linePart = f.StartLine !== undefined && f.StartLine > 0 ? ` 第 ${String(f.StartLine)} 行` : "";
        const line = `- [${source}] 规则 ${f.RuleID}${desc}${commitPart}${filePart}${linePart}（匹配内容已打码）`;
        if (!seenFindings.has(line)) {
          seenFindings.add(line);
          findings.push(line);
        }
      }
    }
  }

  if (findings.length > 0) {
    ctx.writeStderr(
      [
        `已拦下 git push：gitleaks 检出 ${String(findings.length)} 处疑似密钥或隐私，请修改提交后再推：`,
        ...findings,
        "",
      ].join("\n"),
    );
    return 1;
  }

  if (ctx.env["ORCA_BOARD_PUSH_SKIP_REPO_HOOK"] === "1") return 0;

  const origHook = ctx.env["ORCA_BOARD_ORIG_PRE_PUSH_HOOK"]?.trim();
  if (origHook === undefined || origHook.length === 0) return 0;
  if (!(await isExecutableFile(origHook))) return 0;

  try {
    if ((await realpath(origHook)) === (await realpath(HOOK_SCRIPT_PATH))) return 0;
  } catch {
    return 0;
  }

  const cleanEnv: Record<string, string | undefined> = { ...ctx.env };
  const injectedDir = ctx.env["ORCA_BOARD_INJECTED_HOOKS_DIR"];
  if (injectedDir !== undefined && injectedDir.length > 0) {
    const restored = stripInjectedHooksPathParam(cleanEnv["GIT_CONFIG_PARAMETERS"], injectedDir);
    if (restored === undefined) delete cleanEnv["GIT_CONFIG_PARAMETERS"];
    else cleanEnv["GIT_CONFIG_PARAMETERS"] = restored;
  }
  delete cleanEnv["ORCA_BOARD_ORIG_PRE_PUSH_HOOK"];
  delete cleanEnv["ORCA_BOARD_INJECTED_HOOKS_DIR"];
  delete cleanEnv["ORCA_BOARD_PUSH_SKIP_REPO_HOOK"];

  return spawnInherited(origHook, hookArgs, ctx.cwd, cleanEnv, stdinBytes);
}

const entryArg = process.argv[1];
if (
  entryArg !== undefined &&
  realpathSync(SELF_SCRIPT_PATH) === realpathSync(entryArg)
) {
  const rawArgs = process.argv.slice(2);
  const runPromise =
    rawArgs[0] === INTERNAL_HOOK_FLAG
      ? runPrePushHook(rawArgs.slice(1))
      : runGitWrapper(rawArgs);
  runPromise
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      process.stderr.write(`git 防泄露替身执行失败：${formatUnknownError(err)}\n`);
      process.exitCode = 1;
    });
}
