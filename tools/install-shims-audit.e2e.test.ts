import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { installShims, type InstallShimsParams, type InstallShimsResult } from "./guard/shim-installer.ts";
import {
  REPO_ROOT,
  createInstallerFixture,
  type InstallerFixture,
} from "./guard/install-shims-test-fixture.ts";
import {
  buildFakeGitHubToken,
  spawnCommand,
  writeExecutableScript,
} from "./guard-test-helpers.ts";

let fx: InstallerFixture;

beforeEach(async () => {
  fx = await createInstallerFixture();
});

afterEach(async () => {
  await fx.cleanup();
});

function installWithDefaults(overrides: Partial<InstallShimsParams> = {}): Promise<InstallShimsResult> {
  return installShims({
    sourceRoot: REPO_ROOT,
    binDir: fx.binDir,
    installDir: fx.installDir,
    realGit: fx.realGitPath,
    realGh: fx.realGhPath,
    nodeBin: process.execPath,
    gitleaksBin: fx.gitleaksPath,
    privateConfig: fx.privateConfigPath,
    bashBin: fx.bashPath,
    ...overrides,
  });
}

it("审计 #1：安装期不继承调用方 ORCA_BOARD_REAL_*，拒绝 /tmp 与 group 可写 PATH 中的假工具并探针校验 gh/gitleaks", async () => {
  const fakeDir = join(fx.tempDir, "untrusted-fake-bin");
  await mkdir(fakeDir);
  const fakeGit = join(fakeDir, "git");
  const fakeGh = join(fakeDir, "gh");
  const fakeGitleaks = join(fakeDir, "gitleaks");
  await writeExecutableScript(
    fakeGit,
    `#!${fx.bashPath}\nif [ "\${1:-}" = "--version" ]; then echo "git version 2.99.9-FAKE"; exit 0; fi\nexit 0\n`,
  );
  await writeExecutableScript(fakeGh, `#!${fx.bashPath}\necho "NOT_REAL_GH"\n`);
  await writeExecutableScript(fakeGitleaks, `#!${fx.bashPath}\necho "[]"\nexit 0\n`);

  const installed = await installShims({
    sourceRoot: REPO_ROOT,
    binDir: fx.binDir,
    installDir: fx.installDir,
    nodeBin: process.execPath,
    gitleaksBin: fx.gitleaksPath,
    privateConfig: fx.privateConfigPath,
    realGh: fx.realGhPath,
    env: {
      PATH: [".", fakeDir, fx.toolBinDir].join(delimiter),
      HOME: join(fx.tempDir, "h1"),
      ORCA_BOARD_REAL_GIT: fakeGit,
      ORCA_BOARD_REAL_GH: fakeGh,
      ORCA_BOARD_GITLEAKS_BIN: fakeGitleaks,
    },
  });
  expect(installed.resolvedPaths.realGit).not.toBe(fakeGit);

  await expect(installWithDefaults({ realGh: fakeGh })).rejects.toThrow(/gh/i);
  await expect(installWithDefaults({ gitleaksBin: fakeGitleaks })).rejects.toThrow(/gitleaks/i);

  const groupWritableGh = join(fakeDir, "gh-group-writable");
  await writeExecutableScript(
    groupWritableGh,
    `#!${fx.bashPath}\nif [ "\${1:-}" = "--version" ]; then echo "gh version 2.80.0"; exit 0; fi\n`,
  );
  await chmod(groupWritableGh, 0o775);
  await expect(installWithDefaults({ realGh: groupWritableGh })).rejects.toThrow(/group\/other/i);
});

it("审计 #2：快照文件与目录收紧只读，运行期校验完整 SHA-256 拦下篡改，重装能原子修复被篡改的同名快照", async () => {
  const installed = await installWithDefaults();
  const mjsPath = join(installed.releaseDir, "check-git-push.mjs");
  expect((await stat(installed.releaseDir)).mode & 0o222).toBe(0);
  expect((await stat(mjsPath)).mode & 0o222).toBe(0);

  const gitLauncher = await readFile(installed.gitShimPath, "utf8");
  expect(gitLauncher).toMatch(/ORCA_BOARD_SHIM_DIGEST='[0-9a-f]{64}'/u);
  expect(gitLauncher).not.toContain("git-push-shim.sh");

  await chmod(installed.releaseDir, 0o700);
  await chmod(mjsPath, 0o600);
  await writeFile(mjsPath, `${await readFile(mjsPath, "utf8")}\n// tampered\n`, "utf8");

  const emptyHome = join(fx.tempDir, "tamper-home");
  await mkdir(emptyHome);
  const runEnv: Record<string, string | undefined> = {
    PATH: fx.binDir,
    HOME: emptyHome,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  await fx.commitLocal("tamper.txt", "clean\n", "tamper check");
  const blockedPush = await spawnCommand({ bin: installed.gitShimPath, args: ["push", "origin", "main"], cwd: fx.localRepo, env: runEnv });
  expect(blockedPush.code).not.toBe(0);
  expect(blockedPush.stderr).toContain("完整性");

  const blockedGh = await spawnCommand({ bin: installed.ghShimPath, args: ["issue", "view", "61"], cwd: fx.tempDir, env: runEnv });
  expect(blockedGh.code).not.toBe(0);
  expect(blockedGh.stderr).toContain("完整性");

  await chmod(join(installed.releaseDir, "chunks"), 0o700);
  await rm(join(installed.releaseDir, "chunks"), { recursive: true, force: true });

  const repaired = await installWithDefaults();
  expect(repaired.releaseDir).toBe(installed.releaseDir);
  expect(await readFile(mjsPath, "utf8")).not.toContain("// tampered");

  const pushAfterRepair = await spawnCommand({ bin: repaired.gitShimPath, args: ["push", "origin", "main"], cwd: fx.localRepo, env: runEnv });
  expect(pushAfterRepair.code, pushAfterRepair.stderr).toBe(0);

  await fx.commitLocal("secret-after-repair.txt", `token=${buildFakeGitHubToken()}\n`, "secret");
  const blockedSecret = await spawnCommand({ bin: repaired.gitShimPath, args: ["push", "origin", "main"], cwd: fx.localRepo, env: runEnv });
  expect(blockedSecret.code).not.toBe(0);
  expect(blockedSecret.stderr).toContain("github-pat");
});

it("审计 #3：目标 <binDir>/gh 与 <binDir>/git 即使超 4096 字节或不含标记词，重装也绝不把自身当成真二进制写死", async () => {
  await mkdir(fx.binDir, { recursive: true });
  const padding = `# ${"x".repeat(5000)}\n`;
  const bigGhWrapper = join(fx.binDir, "gh");
  const bigGitWrapper = join(fx.binDir, "git");
  await writeExecutableScript(bigGhWrapper, `#!${fx.bashPath}\n${padding}exec '${fx.realGhPath}' "$@"\n`);
  await writeExecutableScript(bigGitWrapper, `#!${fx.bashPath}\n${padding}exec '${fx.realGitPath}' "$@"\n`);

  const installed = await installShims({
    sourceRoot: REPO_ROOT,
    binDir: fx.binDir,
    installDir: fx.installDir,
    nodeBin: process.execPath,
    gitleaksBin: fx.gitleaksPath,
    privateConfig: fx.privateConfigPath,
    env: {
      PATH: [fx.binDir, fx.toolBinDir].join(delimiter),
      HOME: join(fx.tempDir, "h3"),
    },
  });
  expect(installed.resolvedPaths.realGit).not.toBe(bigGitWrapper);
  expect(installed.resolvedPaths.realGh).not.toBe(bigGhWrapper);

  await expect(installWithDefaults({ realGit: bigGitWrapper })).rejects.toThrow(/替身/);
});
