import { spawn } from "node:child_process";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCliIfMain } from "./check-shared.ts";
import {
  analyzeGitArgs,
  stripInjectedHooksPathParam,
  type GitCommandPlan,
} from "./guard/git-push-args.ts";
import {
  checkPrivateConfigReadable,
  DEFAULT_GIT_GITLEAKS_TIMEOUT_MS,
  extractPrePushFiles,
  findRealBinary,
  formatUnknownError,
  hasExecutableCommand,
  isExecutableFile,
  isIgnorableFsProbeError,
  MAX_WRAPPER_DEPTH,
  parsePrePushUpdates,
  readStreamToBuffer,
  redactHomePrefix,
  resolvePrivateConfigPath,
  scanVirtualFilesWithGitleaks,
  verifyGitBinary,
  type PrePushUpdate,
} from "./guard-shared.ts";

export {
  analyzeGitArgs,
  parsePrePushUpdates,
  stripInjectedHooksPathParam,
  type GitCommandPlan,
  type PrePushUpdate,
};

const SELF_SCRIPT_PATH = fileURLToPath(import.meta.url);
const SELF_SCRIPT_DIR = dirname(SELF_SCRIPT_PATH);
const SHIM_SCRIPT_PATH = join(SELF_SCRIPT_DIR, "git-push-shim.sh");
const HOOKS_DIR_PATH = join(SELF_SCRIPT_DIR, "git-push-hooks");
const HOOK_SCRIPT_PATH = join(HOOKS_DIR_PATH, "pre-push");
const INTERNAL_HOOK_FLAG = "--orca-pre-push-hook";

export interface RunOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly cwd?: string;
  readonly gitleaksBin?: string;
  readonly stdinBytes?: Buffer;
  readonly writeStderr?: (text: string) => void;
}

interface EnvContext {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
  readonly cwd: string;
  readonly gitleaksBin: string;
  readonly writeStderr: (text: string) => void;
}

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

function resolveEnvContext(options?: RunOptions): EnvContext {
  const env = options?.env ?? process.env;
  const gitleaksFromEnv = env["ORCA_BOARD_GITLEAKS_BIN"]?.trim();
  return {
    env,
    homeDir: options?.homeDir ?? env["HOME"] ?? homedir(),
    cwd: options?.cwd ?? process.cwd(),
    gitleaksBin:
      options?.gitleaksBin ??
      (gitleaksFromEnv !== undefined && gitleaksFromEnv.length > 0 ? gitleaksFromEnv : "gitleaks"),
    writeStderr:
      options?.writeStderr ??
      ((text: string) => {
        process.stderr.write(text);
      }),
  };
}

async function checkPrerequisites(ctx: EnvContext): Promise<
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
        // 子进程提前退出时跳过 EPIPE，由 close 事件返回退出码
      });
      child.stdin.end(stdinBytes);
    }
  });
}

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
    return spawnInherited(realGit, args, ctx.cwd, { ...ctx.env, ORCA_BOARD_GIT_DEPTH: nextDepth });
  }

  const prereq = await checkPrerequisites(ctx);
  if (!prereq.ok) {
    ctx.writeStderr(`${prereq.reason}\n`);
    return 1;
  }

  const gitErr = await verifyGitBinary(realGit, ctx.cwd, ctx.env);
  if (gitErr !== null) {
    ctx.writeStderr(`已拦下 git push：${gitErr}，不能查就不推。\n`);
    return 1;
  }

  const hookLookup = await captureStdout(
    realGit,
    [...plan.globalArgs, "rev-parse", "--path-format=absolute", "--git-path", "hooks/pre-push"],
    ctx.cwd,
    ctx.env,
  );
  const origHookPath = hookLookup.exitCode === 0 ? hookLookup.stdout.trim() : "";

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

async function chainRepoPrePushHook(
  hookArgs: readonly string[],
  stdinBytes: Buffer,
  ctx: EnvContext,
): Promise<number> {
  if (ctx.env["ORCA_BOARD_PUSH_SKIP_REPO_HOOK"] === "1") return 0;

  const origHook = ctx.env["ORCA_BOARD_ORIG_PRE_PUSH_HOOK"]?.trim();
  if (origHook === undefined || origHook.length === 0) return 0;
  if (!(await isExecutableFile(origHook))) return 0;

  try {
    if ((await realpath(origHook)) === (await realpath(HOOK_SCRIPT_PATH))) return 0;
  } catch (err: unknown) {
    if (isIgnorableFsProbeError(err)) return 0;
    throw err;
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

async function runPrePushHook(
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
  const extracted = await extractPrePushFiles({
    updates,
    gitBin: realGit,
    cwd: ctx.cwd,
    env: ctx.env,
    ...(hookArgs[0] !== undefined ? { remoteName: hookArgs[0] } : {}),
  });
  if (!extracted.ok) {
    ctx.writeStderr(`已拦下 git push：${extracted.message}，不能查就不推。\n`);
    return 1;
  }

  const outcome = await scanVirtualFilesWithGitleaks({
    files: extracted.files,
    env: ctx.env,
    gitleaksBin: ctx.gitleaksBin,
    privateConfigPath: prereq.privateConfigPath,
    timeoutMs: DEFAULT_GIT_GITLEAKS_TIMEOUT_MS,
  });
  if (outcome.kind === "missing_binary") {
    ctx.writeStderr(
      "已拦下 git push：未找到 gitleaks，无法检查密钥和隐私。请先运行 tools/install-gitleaks.sh 安装后再推。\n",
    );
    return 1;
  }
  if (outcome.kind === "error") {
    ctx.writeStderr(`已拦下 git push：${outcome.message}，不能查就不推。\n`);
    return 1;
  }
  if (outcome.kind === "leaks") {
    ctx.writeStderr(
      [
        `已拦下 git push：gitleaks 检出 ${String(outcome.findings.length)} 处疑似密钥或隐私，请修改提交后再推：`,
        ...outcome.findings,
        "",
      ].join("\n"),
    );
    return 1;
  }
  return chainRepoPrePushHook(hookArgs, stdinBytes, ctx);
}

async function runCli(): Promise<void> {
  const rawArgs = process.argv.slice(2);
  process.exitCode =
    rawArgs[0] === INTERNAL_HOOK_FLAG
      ? await runPrePushHook(rawArgs.slice(1))
      : await runGitWrapper(rawArgs);
}

runCliIfMain(import.meta.url, "git 防泄露替身", runCli);
