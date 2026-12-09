// #194 验收预写：第 4、5 条，git 替身一侧。git 替身（安装时用 leak-scan 算默认位置，推送时按它查）找私人词配置的位置。
// 下面的期望表跟 apps/server/src/adapters/config.acceptance.integration.test.ts（后台一侧）里的逐字相同：两边必须找同一个文件。
// 做法：不给 --private-config，按各组环境真装一次替身，再用替身真推送到本地裸仓库，看推送时用的是哪份配置。
// 一律在临时目录里造 HOME / XDG / ORCA_HOME，替身装进临时目录，不动本机 ~/.local/bin 和全局 git 配置。
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  INSTALL_SHIMS_SCRIPT,
  createInstallerFixture,
  type InstallerFixture,
} from "./install-shims-test-fixture.ts";
import { buildFakePrivateConfigToml, spawnCommand } from "../../testing/fixtures/guard-runner.ts";

// ---- 期望表开始（两边逐字相同） ----
const PRIVATE_FILE = "gitleaks-private.toml";

interface PrivateWordsCase {
  readonly name: string;
  readonly env: (root: string) => Readonly<Record<string, string>>;
  readonly expected: (root: string) => string;
  readonly decoys: (root: string) => readonly string[];
}

const PRIVATE_WORDS_CASES: readonly PrivateWordsCase[] = [
  {
    name: "只设 HOME",
    env: (r) => ({ HOME: `${r}/home` }),
    expected: (r) => `${r}/home/.config/orca-board/${PRIVATE_FILE}`,
    decoys: (r) => [`${r}/home/${PRIVATE_FILE}`],
  },
  {
    name: "设了绝对路径的 XDG_CONFIG_HOME",
    env: (r) => ({ HOME: `${r}/home`, XDG_CONFIG_HOME: `${r}/xdg-config` }),
    expected: (r) => `${r}/xdg-config/orca-board/${PRIVATE_FILE}`,
    decoys: (r) => [`${r}/home/.config/orca-board/${PRIVATE_FILE}`],
  },
  {
    name: "设了相对路径的 XDG_CONFIG_HOME",
    env: (r) => ({ HOME: `${r}/home`, XDG_CONFIG_HOME: "rel-xdg-config" }),
    expected: (r) => `${r}/home/.config/orca-board/${PRIVATE_FILE}`,
    decoys: (r) => [`${r}/rel-xdg-config/orca-board/${PRIVATE_FILE}`],
  },
  {
    name: "设了 ORCA_HOME",
    env: (r) => ({ HOME: `${r}/home`, ORCA_HOME: `${r}/orca-home` }),
    expected: (r) => `${r}/home/.config/orca-board/${PRIVATE_FILE}`,
    decoys: (r) => [`${r}/orca-home/config/${PRIVATE_FILE}`, `${r}/orca-home/${PRIVATE_FILE}`],
  },
  {
    name: "设了 ORCA_BOARD_PRIVATE_GITLEAKS",
    env: (r) => ({ HOME: `${r}/home`, ORCA_BOARD_PRIVATE_GITLEAKS: `${r}/custom/private-words.toml` }),
    expected: (r) => `${r}/custom/private-words.toml`,
    decoys: (r) => [`${r}/home/.config/orca-board/${PRIVATE_FILE}`],
  },
];
// ---- 期望表结束 ----

const FIXTURE_CODENAME = "fake-private-codename-xyz99";
let fx: InstallerFixture | null = null;

afterEach(async () => {
  await fx?.cleanup();
  fx = null;
});

async function writePrivateConfig(filePath: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, buildFakePrivateConfigToml(), { encoding: "utf8", mode: 0o600 });
}

async function installShimsWithDefaultPrivateConfig(
  fixture: InstallerFixture,
  caseEnv: Readonly<Record<string, string>>,
): Promise<{ readonly code: number | null; readonly output: string }> {
  const res = await spawnCommand({
    bin: process.execPath,
    args: [
      INSTALL_SHIMS_SCRIPT,
      "--bin-dir", fixture.binDir,
      "--install-dir", fixture.installDir,
      "--real-git", fixture.realGitPath,
      "--real-gh", fixture.realGhPath,
      "--node-bin", process.execPath,
      "--gitleaks-bin", fixture.gitleaksPath,
      "--bash-bin", fixture.bashPath,
    ],
    cwd: fixture.tempDir,
    env: { PATH: fixture.toolBinDir, ...caseEnv },
  });
  return { code: res.code, output: `${res.stdout}\n${res.stderr}` };
}

function pushWithShim(
  fixture: InstallerFixture,
  caseEnv: Readonly<Record<string, string>>,
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  return spawnCommand({
    bin: join(fixture.binDir, "git"),
    args: ["push", "origin", "main"],
    cwd: fixture.localRepo,
    env: {
      PATH: [fixture.binDir, fixture.toolBinDir].join(delimiter),
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      ...caseEnv,
    },
  });
}

function displayForms(filePath: string, home: string): readonly string[] {
  return filePath.startsWith(`${home}/`) ? [filePath, `~${filePath.slice(home.length)}`] : [filePath];
}

async function prepareCase(item: PrivateWordsCase): Promise<{
  readonly fixture: InstallerFixture;
  readonly env: Readonly<Record<string, string>>;
  readonly expected: string;
}> {
  const fixture = await createInstallerFixture();
  fx = fixture;
  await mkdir(join(fixture.tempDir, "home"), { recursive: true });
  return { fixture, env: item.env(fixture.tempDir), expected: item.expected(fixture.tempDir) };
}

for (const item of PRIVATE_WORDS_CASES) {
  it(`第 4 条：${item.name}时，git 替身装好后推送用的私人词配置就是期望表里的位置`, async () => {
    const { fixture, env, expected } = await prepareCase(item);
    await writePrivateConfig(expected);
    const install = await installShimsWithDefaultPrivateConfig(fixture, env);
    expect(install.code, install.output).toBe(0);

    const cleanSha = await fixture.commitLocal("clean.txt", "nothing private here\n", "clean");
    const pushClean = await pushWithShim(fixture, env);
    expect(pushClean.code, pushClean.stderr).toBe(0);
    expect(await fixture.readRemoteMain()).toBe(cleanSha);

    await fixture.commitLocal("codename.txt", `codename ${FIXTURE_CODENAME}\n`, "private");
    const pushPrivate = await pushWithShim(fixture, env);
    expect(pushPrivate.code).not.toBe(0);
    expect(await fixture.readRemoteMain()).toBe(cleanSha);
  });

  it(`第 5 条：${item.name}时，期望位置上的私人词配置没了（别处有也不算），git 替身拒绝推送、不放行，报错写明该放在哪`, async () => {
    const { fixture, env, expected } = await prepareCase(item);
    await writePrivateConfig(expected);
    const install = await installShimsWithDefaultPrivateConfig(fixture, env);
    expect(install.code, install.output).toBe(0);
    const before = await fixture.readRemoteMain();

    await rm(expected);
    for (const decoy of item.decoys(fixture.tempDir)) {
      await writePrivateConfig(decoy);
    }
    expect(existsSync(expected)).toBe(false);
    await fixture.commitLocal("clean-after-removal.txt", "nothing private here\n", "clean after removal");
    const push = await pushWithShim(fixture, env);
    expect(push.code).not.toBe(0);
    expect(await fixture.readRemoteMain()).toBe(before);
    const named = displayForms(expected, env["HOME"] ?? "").filter((form) => push.stderr.includes(form));
    expect(named, push.stderr).not.toEqual([]);
  });
}
