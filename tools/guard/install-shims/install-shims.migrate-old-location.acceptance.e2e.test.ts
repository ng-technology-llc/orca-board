// #279 验收预写：第 3 条（重装时把旧位置 <XDG 数据目录>/orca-board/shims 迁走）、第 4 条（删旧位置失败时不会两份同时生效）。
// 「旧安装」是测试在临时目录里摆的：只读快照 releases/<版本>/、current 软链、<HOME>/.local/bin 里指向它的两个启动文件，
// 同一个 orca-board/ 下再放几样别的文件当 orca 的数据。
// 安全：每次调安装程序前，HOME 和四个 XDG 目录都显式指到 mkdtemp 建的临时目录，并先断言算出来的 HOME、
// XDG 数据目录和传给安装程序的目录都在临时根下面、不在系统账号家目录下面，不满足就直接失败、不调安装程序。
// 测试假定的输出措辞（只认关键字，不认整句）：迁移时输出里有旧位置路径、新位置路径和「已清掉 / 已删除 / 已移除」
// 之类（/已(?:经)?(?:清|删|移除)/）；没迁移时输出里没有旧位置路径、没有「迁」字；
// 传别的 --bin-dir 时输出里有旧位置路径和「--bin-dir」；删不掉时输出里有旧位置路径和 rm -r… 或「手动」。
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { access, chmod, constants, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { resolveEffectiveHomeDir, resolveXdgDataHome } from "@orca-board/host-runtime";
import { INSTALL_SHIMS_SCRIPT, createInstallerFixture, type InstallerFixture } from "./install-shims-test-fixture.ts";
import { computeSnapshotDigest, verifySnapshotReadonlyPermissions } from "./shim-integrity.ts";
import { buildFakeGitHubToken, spawnCommand, writeExecutableScript } from "../../testing/fixtures/guard-runner.ts";

const OLD_VERSION = "01d01d00-5eed5eed";
const CLEARED_RE = /已(?:经)?(?:清|删|移除)/u;
const MANUAL_REMOVE_RE = /\brm\s+-[a-zA-Z]*[rR]|手动/u;

interface Account {
  readonly root: string;
  readonly home: string;
  readonly xdgData: string;
  readonly env: Readonly<Record<string, string>>;
}

interface OldInstall {
  readonly orcaDataDir: string;
  readonly oldRoot: string;
  readonly defaultBinDir: string;
}

let fx: InstallerFixture;
const lockedDirs: string[] = [];

beforeEach(async () => {
  fx = await createInstallerFixture();
});

afterEach(async () => {
  for (const dir of lockedDirs.splice(0)) await chmod(dir, 0o755);
  await fx.cleanup();
});

function isSameOrInside(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

async function createAccount(): Promise<Account> {
  const root = await mkdtemp(join(fx.tempDir, "account-"));
  const dirs = {
    HOME: join(root, "home"),
    XDG_CONFIG_HOME: join(root, "xdg-config"),
    XDG_DATA_HOME: join(root, "xdg-data"),
    XDG_STATE_HOME: join(root, "xdg-state"),
    XDG_CACHE_HOME: join(root, "xdg-cache"),
  };
  for (const dir of Object.values(dirs)) await mkdir(dir, { recursive: true });
  return {
    root,
    home: dirs.HOME,
    xdgData: dirs.XDG_DATA_HOME,
    env: { PATH: fx.toolBinDir, ...dirs, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  };
}

/** 调安装程序前的安全闸：算出来的 HOME、XDG 数据目录和传给安装程序的目录都在临时根下、不在系统账号家目录下。 */
function assertSafeToRunInstaller(account: Account, extraArgs: readonly string[]): void {
  const systemHome = realpathSync(userInfo().homedir);
  const realRoot = realpathSync(account.root);
  const checked = [
    resolveEffectiveHomeDir(account.env),
    resolveXdgDataHome({ env: account.env }),
    ...["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"].map((k) => account.env[k] ?? ""),
  ];
  for (let i = 1; i < extraArgs.length; i += 1) {
    if (extraArgs[i - 1]?.endsWith("-dir") === true) checked.push(resolve(account.root, extraArgs[i] ?? ""));
  }
  const unsafe = checked.filter(
    (p) => !isAbsolute(p) || !isSameOrInside(p, account.root) || isSameOrInside(p, systemHome),
  );
  if (unsafe.length > 0 || !isSameOrInside(realRoot, realpathSync(tmpdir())) || isSameOrInside(realRoot, systemHome)) {
    throw new Error(`安全闸：这些路径不在临时根下或落在系统账号家目录里，不调安装程序：${unsafe.join("、")}`);
  }
}

async function runInstaller(
  account: Account,
  extraArgs: readonly string[] = [],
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

async function writeOldSnapshot(releaseDir: string): Promise<void> {
  await mkdir(join(releaseDir, "git-push-hooks"), { recursive: true });
  const files: readonly (readonly [string, number])[] = [
    ["check-git-push.mjs", 0o444],
    ["check-outbound-github.mjs", 0o444],
    ["manifest.json", 0o444],
    ["git-push-hooks/pre-push", 0o555],
  ];
  for (const [rel, mode] of files) {
    await writeFile(join(releaseDir, rel), `// 旧版本快照里的 ${rel}（测试造的）\n`, "utf8");
    await chmod(join(releaseDir, rel), mode);
  }
  await chmod(join(releaseDir, "git-push-hooks"), 0o555);
  await chmod(releaseDir, 0o555);
}

async function writeOrcaOwnData(orcaDataDir: string): Promise<void> {
  await mkdir(join(orcaDataDir, "backups"), { recursive: true });
  await mkdir(join(orcaDataDir, "shims.keep"), { recursive: true });
  await writeFile(join(orcaDataDir, "orca-board.sqlite"), createHash("sha256").update("db").digest(), { mode: 0o600 });
  await writeFile(join(orcaDataDir, "backups", "orca-board-2026-12-01.sqlite"), "fake backup\n", "utf8");
  await writeFile(join(orcaDataDir, "shims-notes.txt"), "名字以 shims 开头但不是旧位置\n", "utf8");
  await writeFile(join(orcaDataDir, "shims.keep", "keep.txt"), "keep\n", "utf8");
}

/** 在临时 XDG 数据目录下摆一份旧安装，<HOME>/.local/bin 里两个启动文件指向它。 */
async function seedOldInstall(account: Account): Promise<OldInstall> {
  const orcaDataDir = join(account.xdgData, "orca-board");
  const oldRoot = join(orcaDataDir, "shims");
  const releaseDir = join(oldRoot, "releases", OLD_VERSION);
  await writeOldSnapshot(releaseDir);
  await symlink(join("releases", OLD_VERSION), join(oldRoot, "current"));
  await writeOrcaOwnData(orcaDataDir);
  const defaultBinDir = join(account.home, ".local", "bin");
  await mkdir(defaultBinDir, { recursive: true });
  for (const [name, entry] of [["git", "check-git-push.mjs"], ["gh", "check-outbound-github.mjs"]] as const) {
    const text = [
      `#!${fx.bashPath}`,
      `# 由 orca-board tools/install-shims.ts 生成（version: ${OLD_VERSION}）`,
      `exec '${process.execPath}' '${join(releaseDir, entry)}' "$@"`,
      "",
    ].join("\n");
    await writeExecutableScript(join(defaultBinDir, name), text);
  }
  return { orcaDataDir, oldRoot, defaultBinDir };
}

/** 目录树里每样东西的类型、权限和内容哈希（软链记目标，不跟进去）。 */
async function snapshotTree(root: string, skipTop: readonly string[] = []): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string): Promise<void> => {
    const names = (await readdir(rel === "" ? root : join(root, rel))).sort();
    for (const name of names.filter((n) => rel !== "" || !skipTop.includes(n))) {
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

async function isPresent(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") return false;
    throw err;
  }
}

/** 两个启动文件都指向新位置下同一个快照，不再写到旧位置；新快照完整性校验能过。 */
async function expectLaunchersOnNewSnapshot(binDir: string, newRoot: string, oldRoot: string): Promise<void> {
  const versionRe = new RegExp(`${escapeRegExp(join(newRoot, "releases"))}/([^/'"\\s]+)/`, "u");
  const git = await readFile(join(binDir, "git"), "utf8");
  const gh = await readFile(join(binDir, "gh"), "utf8");
  const version = versionRe.exec(git)?.[1] ?? "（git 启动文件没指向新位置）";
  expect(versionRe.exec(gh)?.[1]).toBe(version);
  const oldRe = new RegExp(`${escapeRegExp(oldRoot)}(?=$|[/'"\\s])`, "u");
  expect(oldRe.test(git) || oldRe.test(gh)).toBe(false);

  const releaseDir = join(newRoot, "releases", version);
  expect(await realpath(join(newRoot, "current"))).toBe(await realpath(releaseDir));
  const digest = /ORCA_BOARD_SHIM_DIGEST='([0-9a-f]{64})'/u.exec(git)?.[1];
  expect(await computeSnapshotDigest(releaseDir)).toMatchObject({ ok: true, digest });
  expect(await verifySnapshotReadonlyPermissions(releaseDir)).toBe(true);
}

it("#279 3 不传 --bin-dir、--install-dir 重装：退出码 0，输出写明旧位置、新位置、已清掉；只删旧的 shims/，orca-board/ 下别的原样；启动文件指向新快照", async () => {
  const account = await createAccount();
  const old = await seedOldInstall(account);
  const othersBefore = await snapshotTree(old.orcaDataDir, ["shims"]);
  const newRoot = join(account.xdgData, "orca-board-shims");

  const res = await runInstaller(account);
  expect(res.code, res.output).toBe(0);
  expect(res.output).toContain(old.oldRoot);
  expect(res.output).toContain(newRoot);
  expect(res.output).toMatch(CLEARED_RE);

  expect(await isPresent(old.oldRoot)).toBe(false);
  expect(await snapshotTree(old.orcaDataDir)).toEqual(othersBefore);
  await expectLaunchersOnNewSnapshot(old.defaultBinDir, newRoot, old.oldRoot);
});

it("#279 3 迁过一次以后再跑安装程序：没有迁移的提示，退出码 0", async () => {
  const account = await createAccount();
  const old = await seedOldInstall(account);
  const first = await runInstaller(account);
  expect(first.code, first.output).toBe(0);
  expect(await isPresent(old.oldRoot)).toBe(false);

  const again = await runInstaller(account);
  expect(again.code, again.output).toBe(0);
  expect(again.output).not.toContain(old.oldRoot);
  expect(again.output).not.toMatch(/迁/u);
});

for (const withInstallDir of [false, true]) {
  const label = withInstallDir ? "也传了别的 --install-dir" : "不传 --install-dir";
  it(`#279 3 传别的临时 --bin-dir、${label}：退出码 0，旧的 shims/ 和默认位置的启动文件原样，输出写明旧位置还在、怎样才会迁`, async () => {
    const account = await createAccount();
    const old = await seedOldInstall(account);
    const orcaBefore = await snapshotTree(old.orcaDataDir);
    const binBefore = await snapshotTree(old.defaultBinDir);
    const args = [
      "--bin-dir", join(account.root, "other-bin"),
      ...(withInstallDir ? ["--install-dir", join(account.root, "other-install")] : []),
    ];

    const res = await runInstaller(account, args);
    expect(res.code, res.output).toBe(0);
    expect(await snapshotTree(old.orcaDataDir)).toEqual(orcaBefore);
    expect(await snapshotTree(old.defaultBinDir)).toEqual(binBefore);
    expect(res.output).toContain(old.oldRoot);
    expect(res.output).toContain("--bin-dir");
  });
}

it("#279 4 换完启动文件后删旧位置失败（旧目录的上级不可写）：非 0 退出，写明旧路径和手动删除办法；启动文件已指向新位置，推密钥照样被拦", async () => {
  const account = await createAccount();
  const old = await seedOldInstall(account);
  const newRoot = join(account.xdgData, "orca-board-shims");
  await chmod(old.orcaDataDir, 0o555);
  lockedDirs.push(old.orcaDataDir);
  await expect(access(old.orcaDataDir, constants.W_OK), "造删除失败的前提：上级目录不可写（以 root 跑时造不出来）").rejects.toThrow();

  const res = await runInstaller(account);
  expect(res.code, res.output).not.toBe(0);
  expect(res.output).toContain(old.oldRoot);
  expect(res.output).toMatch(MANUAL_REMOVE_RE);
  await expectLaunchersOnNewSnapshot(old.defaultBinDir, newRoot, old.oldRoot);

  const before = await fx.readRemoteMain();
  await fx.commitLocal("secret.txt", `token=${buildFakeGitHubToken()}\n`, "secret");
  const push = await spawnCommand({
    bin: join(old.defaultBinDir, "git"),
    args: ["push", "origin", "main"],
    cwd: fx.localRepo,
    env: { ...account.env, PATH: [old.defaultBinDir, fx.toolBinDir].join(delimiter) },
  });
  expect(push.code).not.toBe(0);
  expect(push.stderr).toContain("github-pat");
  expect(await fx.readRemoteMain()).toBe(before);
});
