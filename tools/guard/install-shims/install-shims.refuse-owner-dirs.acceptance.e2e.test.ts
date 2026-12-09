// #279 验收预写：第 5 条（--install-dir 指到 orca 默认那份的配置、数据、状态目录本身或里面，直接拒装、什么都不写）。
// 三个目录按安装时的环境算：<XDG_CONFIG_HOME>/orca-board、<XDG_DATA_HOME>/orca-board、<XDG_STATE_HOME>/orca-board，
// 不看 ORCA_HOME、ORCA_DATA_DIR、ORCA_STATE_DIR；比较前解开安装目录和这三个目录已存在部分的软链。
// 安全：只在临时目录里测，从不拿真家目录当参数。每次调安装程序前，HOME 和四个 XDG 目录都显式指到 mkdtemp 建的
// 临时目录，并先断言算出来的 HOME、XDG 数据目录和传给安装程序的目录都在临时根下面、不在系统账号家目录下面。
// 「什么都不写」的测法：拒装前后把整个临时账号根（HOME、XDG、--bin-dir、--install-dir 都在里面）逐项比类型、权限、哈希。
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { resolveEffectiveHomeDir, resolveXdgDataHome } from "@orca-board/host-runtime";
import { INSTALL_SHIMS_SCRIPT, createInstallerFixture, type InstallerFixture } from "./install-shims-test-fixture.ts";
import { spawnCommand, writeExecutableScript } from "../../testing/fixtures/guard-runner.ts";

interface Account {
  readonly root: string;
  readonly xdgConfig: string;
  readonly xdgData: string;
  readonly xdgState: string;
  readonly binDir: string;
  readonly env: Readonly<Record<string, string>>;
}

interface AccountOptions {
  /** XDG_CONFIG_HOME 用一个指向真实目录的软链。 */
  readonly configHomeViaSymlink?: boolean;
  readonly extraEnv?: (root: string) => Readonly<Record<string, string>>;
}

let fx: InstallerFixture;

beforeEach(async () => {
  fx = await createInstallerFixture();
});

afterEach(async () => {
  await fx.cleanup();
});

function isSameOrInside(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

async function createAccount(options: AccountOptions = {}): Promise<Account> {
  const root = await mkdtemp(join(fx.tempDir, "account-"));
  const xdgConfig = join(root, options.configHomeViaSymlink === true ? "xdg-config-real" : "xdg-config");
  const dirs = {
    HOME: join(root, "home"),
    XDG_CONFIG_HOME: options.configHomeViaSymlink === true ? join(root, "xdg-config-link") : xdgConfig,
    XDG_DATA_HOME: join(root, "xdg-data"),
    XDG_STATE_HOME: join(root, "xdg-state"),
    XDG_CACHE_HOME: join(root, "xdg-cache"),
  };
  for (const dir of [dirs.HOME, xdgConfig, dirs.XDG_DATA_HOME, dirs.XDG_STATE_HOME, dirs.XDG_CACHE_HOME]) {
    await mkdir(dir, { recursive: true });
  }
  if (options.configHomeViaSymlink === true) await symlink(xdgConfig, dirs.XDG_CONFIG_HOME);
  // orca 默认那份的三个目录里先放点东西，好看出有没有被写。
  await mkdir(join(xdgConfig, "orca-board"));
  await writeFile(join(xdgConfig, "orca-board", "config.toml"), "# fake orca config\n", "utf8");
  await mkdir(join(dirs.XDG_DATA_HOME, "orca-board"));
  await writeFile(join(dirs.XDG_DATA_HOME, "orca-board", "orca-board.sqlite"), "fake orca db\n", "utf8");
  await mkdir(join(dirs.XDG_STATE_HOME, "orca-board"));
  await writeFile(join(dirs.XDG_STATE_HOME, "orca-board", "server.lock"), "fake lock\n", "utf8");
  // 拒装时用的 --bin-dir：里面已有两个启动文件，看它们有没有被改。
  const binDir = join(root, "refuse-bin");
  await mkdir(binDir);
  await writeExecutableScript(join(binDir, "git"), "#!/bin/sh\n# 原来的 git 启动文件\nexit 0\n");
  await writeExecutableScript(join(binDir, "gh"), "#!/bin/sh\n# 原来的 gh 启动文件\nexit 0\n");
  return {
    root,
    xdgConfig,
    xdgData: dirs.XDG_DATA_HOME,
    xdgState: dirs.XDG_STATE_HOME,
    binDir,
    env: {
      PATH: fx.toolBinDir,
      ...dirs,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      ...(options.extraEnv?.(root) ?? {}),
    },
  };
}

/** 最长的已存在前缀解开软链后的路径（不存在的后半段照原样接上）。 */
function realpathOfExistingPart(path: string): string {
  try {
    return realpathSync(path);
  } catch (err: unknown) {
    if (!(err instanceof Error && "code" in err && err.code === "ENOENT") || dirname(path) === path) throw err;
    return join(realpathOfExistingPart(dirname(path)), path.slice(dirname(path).length + 1));
  }
}

/** 调安装程序前的安全闸：算出来的 HOME、XDG 数据目录和传给安装程序的目录（解开软链后也）都在临时根下、不在系统账号家目录下。 */
function assertSafeToRunInstaller(account: Account, extraArgs: readonly string[]): void {
  const systemHome = realpathSync(userInfo().homedir);
  const realRoot = realpathSync(account.root);
  const checked = [
    resolveEffectiveHomeDir(account.env),
    resolveXdgDataHome({ env: account.env }),
    ...["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"].map((k) => account.env[k] ?? ""),
  ];
  for (let i = 1; i < extraArgs.length; i += 1) {
    if (extraArgs[i - 1]?.endsWith("-dir") !== true) continue;
    const value = resolve(account.root, extraArgs[i] ?? "");
    checked.push(value, realpathOfExistingPart(value));
  }
  const unsafe = checked.filter(
    (p) => !isAbsolute(p) || !(isSameOrInside(p, account.root) || isSameOrInside(p, realRoot)) || isSameOrInside(p, systemHome),
  );
  if (unsafe.length > 0 || !isSameOrInside(realRoot, realpathSync(tmpdir())) || isSameOrInside(realRoot, systemHome)) {
    throw new Error(`安全闸：这些路径不在临时根下或落在系统账号家目录里，不调安装程序：${unsafe.join("、")}`);
  }
}

async function runInstaller(
  account: Account,
  extraArgs: readonly string[],
): Promise<{ readonly code: number | null; readonly output: string }> {
  assertSafeToRunInstaller(account, extraArgs);
  const res = await spawnCommand({
    bin: process.execPath,
    args: [
      INSTALL_SHIMS_SCRIPT,
      "--real-git", fx.realGitPath,
      "--real-gh", fx.realGhPath,
      "--node-bin", process.execPath,
      "--gitleaks-bin", fx.gitleaksPath,
      "--bash-bin", fx.bashPath,
      "--private-config", fx.privateConfigPath,
      ...extraArgs,
    ],
    cwd: account.root,
    env: account.env,
  });
  return { code: res.code, output: `${res.stdout}\n${res.stderr}` };
}

/** 目录树里每样东西的类型、权限和内容哈希（软链记目标，不跟进去）。 */
async function snapshotTree(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string): Promise<void> => {
    for (const name of (await readdir(rel === "" ? root : join(root, rel))).sort()) {
      const childRel = rel === "" ? name : `${rel}/${name}`;
      const full = join(root, childRel);
      const info = await lstat(full);
      const mode = (info.mode & 0o7777).toString(8);
      if (info.isSymbolicLink()) out[childRel] = `link:${await readlink(full)}`;
      else if (info.isDirectory()) out[childRel] = `dir:${mode}`;
      else out[childRel] = `file:${mode}:${createHash("sha256").update(await readFile(full)).digest("hex")}`;
      if (info.isDirectory()) await walk(childRel);
    }
  };
  await walk("");
  return out;
}

interface RefuseCase {
  readonly name: string;
  readonly options?: AccountOptions;
  readonly installDir: (account: Account) => Promise<string>;
}

const withOrcaHome = (root: string): Readonly<Record<string, string>> => ({
  ORCA_HOME: join(root, "orca-home"),
  ORCA_DATA_DIR: join(root, "orca-data-elsewhere"),
  ORCA_STATE_DIR: join(root, "orca-state-elsewhere"),
});

const REFUSE_CASES: readonly RefuseCase[] = [
  { name: "数据目录本身", installDir: (a) => Promise.resolve(join(a.xdgData, "orca-board")) },
  { name: "数据目录里面（还不存在的子目录）", installDir: (a) => Promise.resolve(join(a.xdgData, "orca-board", "new-shims", "deeper")) },
  { name: "数据目录里的旧位置 orca-board/shims", installDir: (a) => Promise.resolve(join(a.xdgData, "orca-board", "shims")) },
  { name: "状态目录本身", installDir: (a) => Promise.resolve(join(a.xdgState, "orca-board")) },
  { name: "状态目录里面", installDir: (a) => Promise.resolve(join(a.xdgState, "orca-board", "shims")) },
  { name: "配置目录本身", installDir: (a) => Promise.resolve(join(a.xdgConfig, "orca-board")) },
  { name: "配置目录里面", installDir: (a) => Promise.resolve(join(a.xdgConfig, "orca-board", "shims")) },
  {
    name: "经一个指向数据目录的软链绕进去",
    installDir: async (a) => {
      await symlink(join(a.xdgData, "orca-board"), join(a.root, "via-data"));
      return join(a.root, "via-data", "shims");
    },
  },
  {
    name: "经一个指向 XDG 状态根的软链绕进去、后半段还不存在",
    installDir: async (a) => {
      await symlink(a.xdgState, join(a.root, "via-state"));
      return join(a.root, "via-state", "orca-board", "not-yet", "shims");
    },
  },
  {
    name: "XDG_CONFIG_HOME 本身是软链、--install-dir 写的是真实路径",
    options: { configHomeViaSymlink: true },
    installDir: async (a) => join(await realpath(a.xdgConfig), "orca-board", "shims"),
  },
  {
    name: "设了 ORCA_HOME、ORCA_DATA_DIR、ORCA_STATE_DIR 时的数据目录",
    options: { extraEnv: withOrcaHome },
    installDir: (a) => Promise.resolve(join(a.xdgData, "orca-board", "shims")),
  },
  {
    name: "设了 ORCA_HOME、ORCA_DATA_DIR、ORCA_STATE_DIR 时的配置目录",
    options: { extraEnv: withOrcaHome },
    installDir: (a) => Promise.resolve(join(a.xdgConfig, "orca-board", "shims")),
  },
];

for (const item of REFUSE_CASES) {
  it(`#279 5 --install-dir 指到${item.name}：非 0 退出，报错写明新位置，启动文件和安装目录都没被建或改`, async () => {
    const account = await createAccount(item.options);
    const installDir = await item.installDir(account);
    const before = await snapshotTree(account.root);

    const res = await runInstaller(account, ["--bin-dir", account.binDir, "--install-dir", installDir]);
    expect(res.code, res.output).not.toBe(0);
    expect(res.output).toContain(join(account.xdgData, "orca-board-shims"));
    expect(await snapshotTree(account.root)).toEqual(before);
  });
}

it("#279 5 设了 ORCA_HOME 不改变拦的范围：装到 <ORCA_HOME>/data 下不算 orca 默认那份的目录，照常装", async () => {
  const account = await createAccount({ extraEnv: withOrcaHome });
  const installDir = join(account.root, "orca-home", "data", "shims");
  const res = await runInstaller(account, ["--bin-dir", join(account.root, "orca-home-bin"), "--install-dir", installDir]);
  expect(res.code, res.output).toBe(0);
  expect(isSameOrInside(await realpath(join(installDir, "current")), await realpath(join(installDir, "releases")))).toBe(true);
});
