// #291 验收预写：第 2 条（用安装程序在临时 HOME/XDG 下真装一份替身，把它的启动文件目录放 PATH 最前面：
// findRealGitBinary、findRealGhBinary、resolveNonShimGitBinary 都不把它当真 git / 真 gh）。
// 安全：调安装程序前，HOME 和四个 XDG 目录都显式指到 mkdtemp 建的临时目录，不传 --bin-dir、--install-dir
// （落在临时 HOME/XDG 下），并先断言这些目录都在临时根下面、不在系统账号家目录下面，不满足就直接失败、不调安装程序。
// 真 git、真 gh、bash 只从固定的系统目录里找（解开软链后落在系统账号家目录下的不要）；安装程序和被测函数拿到的
// PATH 只有临时目录和这些系统目录，不含本机装替身的目录。删目录只删本测试 mkdtemp 建的临时根。
import { constants as fsConstants, realpathSync } from "node:fs";
import { access, mkdir, mkdtemp, open, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { basename, delimiter, isAbsolute, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import {
  resolveEffectiveHomeDir,
  resolveXdgConfigHome,
  resolveXdgDataHome,
  resolveXdgStateHome,
} from "@orca-board/host-runtime";
import { resolveNonShimGitBinary } from "@orca-board/leak-scan";
import { findRealGitBinary } from "../../check-git-push.ts";
import { findRealGhBinary } from "../../check-outbound-github.ts";
import { buildFakePrivateConfigToml, spawnCommand } from "../../testing/fixtures/guard-runner.ts";
import { INSTALL_SHIMS_SCRIPT } from "./install-shims-test-fixture.ts";
import { unlockTreeWritable } from "./shim-integrity.ts";

const SYSTEM_BIN_DIRS: readonly string[] = ["/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"];
const TEMP_PREFIX = "orca-shim-detect-e2e-";
const ACCOUNT_DIR_KEYS = ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"] as const;

interface SystemBins {
  readonly gitDir: string;
  readonly ghDir: string;
  readonly git: string;
  readonly gh: string;
  readonly bash: string;
}

interface InstalledShims {
  readonly launcherDir: string;
  readonly bins: SystemBins;
}

let tempRoot: string | undefined;
let installing: Promise<InstalledShims> | undefined;

function isSameOrInside(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

function systemHome(): string {
  return realpathSync(userInfo().homedir);
}

/** 可执行的普通文件、开头不是 `#!`（二进制），解开软链后不在系统账号家目录下。 */
async function isSystemBinary(candidate: string): Promise<boolean> {
  try {
    const real = await realpath(candidate);
    if (isSameOrInside(real, systemHome())) return false;
    if (!(await stat(real)).isFile()) return false;
    await access(real, fsConstants.X_OK);
    const fh = await open(real, "r");
    try {
      const head = Buffer.alloc(2);
      const { bytesRead } = await fh.read(head, 0, 2, 0);
      return !(bytesRead === 2 && head[0] === 0x23 && head[1] === 0x21);
    } finally {
      await fh.close();
    }
  } catch (err: unknown) {
    if (err !== null && typeof err === "object" && "code" in err) return false;
    throw err;
  }
}

async function findSystemBinaryDir(name: string): Promise<string> {
  for (const dir of SYSTEM_BIN_DIRS) {
    if (await isSystemBinary(join(dir, name))) return dir;
  }
  throw new Error(`测试环境的系统目录（${SYSTEM_BIN_DIRS.join("、")}）里找不到真 ${name}（二进制）`);
}

async function findSystemBins(): Promise<SystemBins> {
  const gitDir = await findSystemBinaryDir("git");
  const ghDir = await findSystemBinaryDir("gh");
  const bashDir = await findSystemBinaryDir("bash");
  return { gitDir, ghDir, git: join(gitDir, "git"), gh: join(ghDir, "gh"), bash: join(bashDir, "bash") };
}

/** gitleaks 不是替身，照现有夹具的找法：ORCA_BOARD_GITLEAKS_BIN 或 PATH 里第一个可执行的 gitleaks。 */
async function findGitleaks(): Promise<string> {
  const explicit = process.env["ORCA_BOARD_GITLEAKS_BIN"]?.trim();
  const candidates = [
    ...(explicit !== undefined && explicit.length > 0 ? [explicit] : []),
    ...(process.env["PATH"] ?? "").split(delimiter).filter((d) => isAbsolute(d)).map((d) => join(d, "gitleaks")),
  ];
  for (const candidate of candidates) {
    if (await isExecutableBinary(candidate)) return candidate;
  }
  throw new Error("测试环境未找到 gitleaks");
}

async function isExecutableBinary(candidate: string): Promise<boolean> {
  try {
    if (!(await stat(candidate)).isFile()) return false;
    await access(candidate, fsConstants.X_OK);
    return true;
  } catch (err: unknown) {
    if (err !== null && typeof err === "object" && "code" in err) return false;
    throw err;
  }
}

function binPath(...dirs: readonly string[]): string {
  return [...new Set(dirs)].join(delimiter);
}

/** 调安装程序前的安全闸：HOME、四个 XDG 目录和按它们算出的 orca 默认目录都在临时根下、不在系统账号家目录下。 */
function assertSafeToRunInstaller(root: string, env: Readonly<Record<string, string>>): void {
  const realRoot = realpathSync(root);
  const tempBase = realpathSync(tmpdir());
  const home = systemHome();
  const checked = [
    ...ACCOUNT_DIR_KEYS.map((key) => env[key] ?? ""),
    resolveEffectiveHomeDir(env),
    resolveXdgConfigHome({ env }),
    resolveXdgDataHome({ env }),
    resolveXdgStateHome({ env }),
  ];
  const unsafe = checked.filter((p) => !isAbsolute(p) || !isSameOrInside(p, root) || isSameOrInside(p, home));
  if (unsafe.length > 0 || !isSameOrInside(realRoot, tempBase) || isSameOrInside(realRoot, home)) {
    throw new Error(`安全闸：这些路径不在临时根下或落在系统账号家目录里，不调安装程序：${[...unsafe, realRoot].join("、")}`);
  }
}

async function installIntoTempAccount(root: string): Promise<InstalledShims> {
  const bins = await findSystemBins();
  const gitleaks = await findGitleaks();
  const dirs: Record<(typeof ACCOUNT_DIR_KEYS)[number], string> = {
    HOME: join(root, "home"),
    XDG_CONFIG_HOME: join(root, "xdg-config"),
    XDG_DATA_HOME: join(root, "xdg-data"),
    XDG_STATE_HOME: join(root, "xdg-state"),
    XDG_CACHE_HOME: join(root, "xdg-cache"),
  };
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true });
  const privateConfig = join(root, "fake-private.toml");
  await writeFile(privateConfig, buildFakePrivateConfigToml(), "utf8");
  const env: Record<string, string> = {
    ...dirs,
    PATH: binPath(bins.gitDir, bins.ghDir),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  assertSafeToRunInstaller(root, env);
  const res = await spawnCommand({
    bin: process.execPath,
    args: [
      INSTALL_SHIMS_SCRIPT,
      "--real-git", bins.git,
      "--real-gh", bins.gh,
      "--node-bin", process.execPath,
      "--gitleaks-bin", gitleaks,
      "--bash-bin", bins.bash,
      "--private-config", privateConfig,
    ],
    cwd: root,
    env,
  });
  if (res.code !== 0) throw new Error(`安装程序退出码 ${String(res.code)}：${res.stdout}\n${res.stderr}`);
  return { launcherDir: join(dirs.HOME, ".local", "bin"), bins };
}

afterAll(async () => {
  if (tempRoot === undefined) return;
  const realBase = realpathSync(tmpdir());
  if (!isSameOrInside(realpathSync(tempRoot), realBase) || !basename(tempRoot).startsWith(TEMP_PREFIX)) {
    throw new Error(`拒删不是本测试 mkdtemp 建的目录：${tempRoot}`);
  }
  await unlockTreeWritable(tempRoot);
  await rm(tempRoot, { recursive: true, force: true });
});

/** 三条测试共用一次安装；第一条测试里真装（算在测试自己的限时里）。 */
async function requireInstalled(): Promise<InstalledShims> {
  installing ??= (async () => {
    tempRoot = await mkdtemp(join(tmpdir(), TEMP_PREFIX));
    return installIntoTempAccount(tempRoot);
  })();
  const installed = await installing;
  for (const name of ["git", "gh"]) {
    const text = await readFile(join(installed.launcherDir, name), "utf8");
    expect(text.startsWith("#!"), `${name} 启动文件是 #! 脚本`).toBe(true);
  }
  return installed;
}

function launcherFirstEnv(shims: InstalledShims): { readonly PATH: string } {
  return { PATH: binPath(shims.launcherDir, shims.bins.gitDir, shims.bins.ghDir) };
}

it("#291 2 真装的替身启动文件目录放 PATH 最前面：findRealGitBinary 返回真 git，不返回 git 启动文件", async () => {
  const shims = await requireInstalled();
  expect(await findRealGitBinary({ env: launcherFirstEnv(shims) })).toBe(shims.bins.git);
});

it("#291 2 真装的替身启动文件目录放 PATH 最前面：findRealGhBinary 返回真 gh，不返回 gh 启动文件", async () => {
  const shims = await requireInstalled();
  expect(await findRealGhBinary({ env: launcherFirstEnv(shims) })).toBe(shims.bins.gh);
});

it('#291 2 真装的替身启动文件目录放 PATH 最前面：resolveNonShimGitBinary("git", env) 返回真 git，不返回 git 启动文件', async () => {
  const shims = await requireInstalled();
  expect(resolveNonShimGitBinary("git", launcherFirstEnv(shims))).toBe(shims.bins.git);
});
