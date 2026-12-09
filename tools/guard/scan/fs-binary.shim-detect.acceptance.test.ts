// #291 验收预写：第 1 条（像替身的启动文件把标记放在第 4096 字节以后、文件 8 KB 以上，git、gh 各一个，
// findRealGitBinary / findRealGhBinary 跳过它、返回真 git / 真 gh）、第 3 条（不误认：真 git、真 gh 二进制和
// 不带任何标记的普通 #! 脚本照常认成真的）。resolveNonShimGitBinary 的同两条见
// packages/leak-scan/src/git/git-binary-resolve.shim-detect.acceptance.test.ts。
// 安全：只在 mkdtemp 建的临时目录里造文件；传给被测函数的 PATH 只有临时目录和真 git、真 gh 所在的系统目录
// （只从固定的系统目录里找，解开软链后落在系统账号家目录下的不要），不会混进本机装的替身。
import { constants as fsConstants, realpathSync } from "node:fs";
import { access, mkdir, mkdtemp, open, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { findRealGitBinary } from "../../check-git-push.ts";
import { findRealGhBinary } from "../../check-outbound-github.ts";
import { writeExecutableScript } from "../../testing/fixtures/executable-script.ts";
import {
  renderGhLauncherScript,
  renderGitLauncherScript,
  type LauncherRenderParams,
} from "../install-shims/shim-installer-render.ts";

const SYSTEM_BIN_DIRS: readonly string[] = ["/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"];
const HEAD_LIMIT_BYTES = 4096;
const MIN_LAUNCHER_BYTES = 8 * 1024;
/** 替身启动文件里能认出「这是替身」的字样（含两个入口文件名和写死的快照摘要变量名）。 */
const SHIM_MARKER_WORDS: readonly string[] = [
  "check-git-push",
  "check-outbound-github",
  "git-push-shim",
  "ORCA_BOARD_SHIM_DIGEST",
];
const PAD_LINE = "# long comment line that makes this script longer than the first 4096 bytes on its own\n";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "orca-shim-detect-unit-"));
});

afterEach(async () => {
  if (!tempDir.startsWith(join(tmpdir(), "orca-shim-detect-unit-"))) {
    throw new Error(`拒删不是本测试 mkdtemp 建的目录：${tempDir}`);
  }
  await rm(tempDir, { recursive: true, force: true });
});

function isSameOrInside(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

function isMissingOrDenied(err: unknown): boolean {
  return err !== null && typeof err === "object" && "code" in err;
}

/** 可执行的普通文件、开头不是 `#!`（二进制），解开软链后不在系统账号家目录下。 */
async function isSystemBinary(candidate: string): Promise<boolean> {
  try {
    const real = await realpath(candidate);
    if (isSameOrInside(real, realpathSync(userInfo().homedir))) return false;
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
    if (isMissingOrDenied(err)) return false;
    throw err;
  }
}

async function findSystemBinaryDir(name: string): Promise<string> {
  for (const dir of SYSTEM_BIN_DIRS) {
    if (await isSystemBinary(join(dir, name))) return dir;
  }
  throw new Error(`测试环境的系统目录（${SYSTEM_BIN_DIRS.join("、")}）里找不到真 ${name}（二进制）`);
}

interface RealBins {
  readonly gitDir: string;
  readonly ghDir: string;
  readonly git: string;
  readonly gh: string;
}

async function findRealBins(): Promise<RealBins> {
  const gitDir = await findSystemBinaryDir("git");
  const ghDir = await findSystemBinaryDir("gh");
  return { gitDir, ghDir, git: join(gitDir, "git"), gh: join(ghDir, "gh") };
}

function pathOf(...dirs: readonly string[]): string {
  return [...new Set(dirs)].join(delimiter);
}

function renderParams(launcherDir: string, real: RealBins): LauncherRenderParams {
  return {
    version: "shim-detect-test",
    digest: "a".repeat(64),
    bashBin: "/bin/bash",
    nodeBin: join(tempDir, "node-home", "bin", "node"),
    realGit: real.git,
    realGh: real.gh,
    gitleaksBin: join(tempDir, "gitleaks-home", "gitleaks"),
    privateConfig: join(tempDir, "config-home", "gitleaks-private.toml"),
    gitShimPath: join(launcherDir, "git"),
    ghShimPath: join(launcherDir, "gh"),
    releaseDir: join(tempDir, "shims-home", "releases", "shim-detect-test"),
  };
}

function padding(bytes: number): string {
  return PAD_LINE.repeat(Math.ceil(bytes / PAD_LINE.length));
}

type Layout = "marker-at-end" | "marker-in-middle";

/** 照安装程序生成的启动文件，在 shebang 后塞长注释，把标记推到第 4096 字节以后，文件 8 KB 以上。 */
function padLauncher(rendered: string, layout: Layout): string {
  const firstNewline = rendered.indexOf("\n");
  const shebang = rendered.slice(0, firstNewline + 1);
  const body = rendered.slice(firstNewline + 1);
  if (layout === "marker-at-end") {
    return `${shebang}${padding(MIN_LAUNCHER_BYTES)}${body}`;
  }
  return `${shebang}${padding(HEAD_LIMIT_BYTES + 256)}${body}${padding(MIN_LAUNCHER_BYTES)}`;
}

async function writeFakeLaunchers(layout: Layout, real: RealBins): Promise<string> {
  const launcherDir = join(tempDir, `fake-launchers-${layout}`);
  await mkdir(launcherDir);
  const params = renderParams(launcherDir, real);
  await writeExecutableScript(join(launcherDir, "git"), padLauncher(renderGitLauncherScript(params), layout));
  await writeExecutableScript(join(launcherDir, "gh"), padLauncher(renderGhLauncherScript(params), layout));
  for (const name of ["git", "gh"]) {
    const bytes = await readFile(join(launcherDir, name));
    const head = bytes.subarray(0, HEAD_LIMIT_BYTES).toString("utf8");
    const whole = bytes.toString("utf8");
    expect(bytes.length, `${name} 启动文件要 8 KB 以上`).toBeGreaterThanOrEqual(MIN_LAUNCHER_BYTES);
    expect(whole.startsWith("#!"), `${name} 启动文件要以 #! 开头`).toBe(true);
    expect(SHIM_MARKER_WORDS.filter((w) => head.includes(w)), `${name} 开头 4096 字节里不能有标记`).toEqual([]);
    expect(SHIM_MARKER_WORDS.some((w) => whole.includes(w)), `${name} 第 4096 字节以后要有标记`).toBe(true);
  }
  return launcherDir;
}

for (const layout of ["marker-at-end", "marker-in-middle"] as const) {
  it(`#291 1 标记在第 4096 字节以后（${layout}）的 git、gh 启动文件放 PATH 最前：findRealGitBinary 返回真 git、findRealGhBinary 返回真 gh`, async () => {
    const real = await findRealBins();
    const launcherDir = await writeFakeLaunchers(layout, real);
    const env = { PATH: pathOf(launcherDir, real.gitDir, real.ghDir) };

    expect.soft(await findRealGitBinary({ env }), "findRealGitBinary").toBe(real.git);
    expect.soft(await findRealGhBinary({ env }), "findRealGhBinary").toBe(real.gh);
  });
}

it("#291 3 只有真 git、真 gh 所在的系统目录时，findRealGitBinary、findRealGhBinary 照常返回这两个二进制", async () => {
  const real = await findRealBins();
  const env = { PATH: pathOf(real.gitDir, real.ghDir) };

  expect(await findRealGitBinary({ env })).toBe(real.git);
  expect(await findRealGhBinary({ env })).toBe(real.gh);
});

for (const size of ["short", "long"] as const) {
  it(`#291 3 #! 开头、不带任何标记的普通脚本（${size === "short" ? "短" : "8 KB 以上"}）照常认成真 git、真 gh`, async () => {
    const real = await findRealBins();
    const scriptDir = join(tempDir, `plain-scripts-${size}`);
    await mkdir(scriptDir);
    const comment = size === "long" ? padding(MIN_LAUNCHER_BYTES) : "";
    await writeExecutableScript(join(scriptDir, "git"), `#!/bin/sh\n${comment}exec '${real.git}' "$@"\n`);
    await writeExecutableScript(join(scriptDir, "gh"), `#!/bin/sh\n${comment}exec '${real.gh}' "$@"\n`);
    const env = { PATH: pathOf(scriptDir, real.gitDir, real.ghDir) };

    expect(await findRealGitBinary({ env })).toBe(join(scriptDir, "git"));
    expect(await findRealGhBinary({ env })).toBe(join(scriptDir, "gh"));
  });
}
