import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { findRealGitBinary } from "../check-git-push.ts";
import { findRealGhBinary } from "../check-outbound-github.ts";
import {
  checkPrivateConfigReadable,
  isExecutableFile,
  verifyExplicitRealBinary,
  verifyGitBinary,
} from "./fs-binary.ts";
import { GH_WRAPPER_MARKERS, GIT_WRAPPER_MARKERS } from "./shim-config.ts";
import {
  assertSafePathValue,
  assertValidShebangBinary,
  type InstallShimsCliOptions,
} from "./shim-installer-render.ts";
import { resolvePrivateConfigPath } from "./types.ts";

const FALLBACK_SYSTEM_PATH = "/usr/bin:/bin";

export interface InstallShimsParams extends Omit<InstallShimsCliOptions, "showHelp"> {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string;
}

export interface ResolvedInstallPaths {
  readonly sourceRoot: string;
  readonly binDir: string;
  readonly installDir: string;
  readonly bashBin: string;
  readonly nodeBin: string;
  readonly realGit: string;
  readonly realGh: string;
  readonly gitleaksBin: string;
  readonly privateConfig: string;
}

async function findExecutableOnPath(
  name: string,
  pathText: string | undefined,
): Promise<string | null> {
  for (const dir of (pathText ?? "").split(delimiter)) {
    if (dir.length === 0) continue;
    const candidate = join(dir, name);
    if (await isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function resolveOptionalAbsolute(raw: string | undefined, cwd: string): string | null {
  const trimmed = raw?.trim();
  if (trimmed === undefined || trimmed.length === 0) return null;
  return resolve(cwd, trimmed);
}

async function resolveTargetRealGit(
  explicit: string | null,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): Promise<string> {
  const candidate = explicit ?? (await findRealGitBinary({ env }));
  if (candidate === null) {
    throw new Error("未找到真正的 git 可执行文件；请用 --real-git <绝对路径> 显式指定。");
  }
  assertSafePathValue(candidate, "真 git 路径");
  const usable = await verifyExplicitRealBinary({
    candidatePath: candidate,
    env,
    shimEnvVar: "ORCA_BOARD_GIT_SHIM",
    selfPaths: [],
    wrapperMarkers: GIT_WRAPPER_MARKERS,
  });
  if (!usable) {
    throw new Error(`指定的真 git 不可执行或指向替身自身：${candidate}`);
  }
  const gitErr = await verifyGitBinary(candidate, cwd, env);
  if (gitErr !== null) {
    throw new Error(`真 git 校验失败（${candidate}）：${gitErr}`);
  }
  return candidate;
}

async function resolveTargetRealGh(
  explicit: string | null,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string> {
  const candidate = explicit ?? (await findRealGhBinary({ env }));
  if (candidate === null) {
    throw new Error("未找到真正的 gh 可执行文件；请先安装 GitHub CLI 或用 --real-gh <绝对路径> 指定。");
  }
  assertSafePathValue(candidate, "真 gh 路径");
  const usable = await verifyExplicitRealBinary({
    candidatePath: candidate,
    env,
    shimEnvVar: "ORCA_BOARD_GH_SHIM",
    selfPaths: [],
    wrapperMarkers: GH_WRAPPER_MARKERS,
  });
  if (!usable) {
    throw new Error(`指定的真 gh 不可执行或指向替身自身：${candidate}`);
  }
  return candidate;
}

async function resolveTargetBash(
  explicit: string | null,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string> {
  const searchPath = [env["PATH"] ?? "", FALLBACK_SYSTEM_PATH]
    .filter((entry) => entry.length > 0)
    .join(delimiter);
  const candidate = explicit ?? (await findExecutableOnPath("bash", searchPath));
  if (candidate === null || !(await isExecutableFile(candidate))) {
    throw new Error("未找到可执行的 bash；请用 --bash-bin <绝对路径> 显式指定。");
  }
  assertValidShebangBinary(candidate);
  return candidate;
}

async function resolveTargetGitleaks(
  explicit: string | null,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string> {
  const fromEnv = env["ORCA_BOARD_GITLEAKS_BIN"]?.trim();
  const candidate =
    explicit ??
    (fromEnv !== undefined && fromEnv.length > 0 ? fromEnv : null) ??
    (await findExecutableOnPath("gitleaks", env["PATH"]));
  if (candidate === null || !(await isExecutableFile(candidate))) {
    throw new Error("未找到可执行的 gitleaks；请先运行 tools/install-gitleaks.sh 或用 --gitleaks-bin 指定。");
  }
  assertSafePathValue(candidate, "gitleaks 路径");
  return candidate;
}

export async function resolveAllInstallPaths(
  params: InstallShimsParams,
): Promise<ResolvedInstallPaths> {
  const env = params.env ?? process.env;
  const cwd = params.cwd ?? process.cwd();
  const homeDir = env["HOME"]?.trim() ?? homedir();
  const xdgDataHome = env["XDG_DATA_HOME"]?.trim();
  const defaultDataRoot =
    xdgDataHome !== undefined && xdgDataHome.length > 0
      ? xdgDataHome
      : join(homeDir, ".local", "share");

  const sourceRoot = resolve(cwd, params.sourceRoot ?? resolve(import.meta.dirname, "..", ".."));
  const binDir = resolve(cwd, params.binDir ?? join(homeDir, ".local", "bin"));
  const installDir = resolve(cwd, params.installDir ?? join(defaultDataRoot, "orca-board", "shims"));
  const nodeBin = resolveOptionalAbsolute(params.nodeBin, cwd) ?? process.execPath;
  assertSafePathValue(nodeBin, "node 路径");
  if (!(await isExecutableFile(nodeBin))) {
    throw new Error(`指定的 node 不可执行：${nodeBin}`);
  }

  const privateConfig =
    resolveOptionalAbsolute(params.privateConfig, cwd) ??
    resolvePrivateConfigPath(env, homeDir);
  assertSafePathValue(privateConfig, "本机私人词配置路径");
  const privErr = await checkPrivateConfigReadable(privateConfig);
  if (privErr !== null) {
    throw new Error(`本机私人词配置不可用（${privateConfig}：${privErr}），请先按 docs/privacy-words.md 配置。`);
  }

  const [bashBin, realGit, realGh, gitleaksBin] = await Promise.all([
    resolveTargetBash(resolveOptionalAbsolute(params.bashBin, cwd), env),
    resolveTargetRealGit(resolveOptionalAbsolute(params.realGit, cwd), env, cwd),
    resolveTargetRealGh(resolveOptionalAbsolute(params.realGh, cwd), env),
    resolveTargetGitleaks(resolveOptionalAbsolute(params.gitleaksBin, cwd), env),
  ]);

  return { sourceRoot, binDir, installDir, bashBin, nodeBin, realGit, realGh, gitleaksBin, privateConfig };
}
