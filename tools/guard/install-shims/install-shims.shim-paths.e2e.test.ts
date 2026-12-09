import { mkdir, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  buildFakeGitHubToken,
  buildFakePrivateConfigToml,
  createIsolatedToolBin,
  spawnCommand,
  writeExecutableScript,
} from "../../testing/fixtures/guard-runner.ts";
import {
  CHECK_GIT_PUSH_SCRIPT,
  GIT_PUSH_SHIM_SCRIPT,
  createGitPushFixture,
  type GitPushFixture,
} from "../git-push/git-push-test-fixture.ts";
import { OUTBOUND_GH_SCRIPT } from "../outbound-github/outbound-gh-test-fixture.ts";

let fx: GitPushFixture;

beforeEach(async () => {
  fx = await createGitPushFixture();
});

afterEach(async () => {
  await fx.cleanup();
});

async function prepareHomeWithValidPrivateConfig(homeDir: string): Promise<string> {
  const cfgDir = join(homeDir, ".config", "orca-board");
  await mkdir(cfgDir, { recursive: true });
  const cfgPath = join(cfgDir, "gitleaks-private.toml");
  await writeFile(cfgPath, buildFakePrivateConfigToml(), "utf8");
  return cfgPath;
}

async function resolveSystemBashPath(): Promise<string> {
  const tools = await createIsolatedToolBin({
    dir: join(fx.tempDir, "probe-bash-bin"),
    hostEnv: process.env,
    includeGitleaks: true,
  });
  return join(tools.binDir, "bash");
}

it("git 替身缺任何必需绝对路径时不悄悄退回 HOME 或 PATH，直接报错提示重装（#61）", async () => {
  const homeWithConfig = join(fx.tempDir, "home-with-config");
  const validPrivateConfig = await prepareHomeWithValidPrivateConfig(homeWithConfig);
  const tools = await createIsolatedToolBin({
    dir: join(fx.tempDir, "probe-tools"),
    hostEnv: process.env,
    includeGit: true,
    includeGitleaks: true,
  });
  if (tools.gitleaksPath === null || tools.realGitPath === null) {
    throw new Error("测试环境缺少真 git 或 gitleaks");
  }

  await fx.commitFile("clean.txt", "干净改动\n", "clean");
  const fullEnv: Record<string, string | undefined> = {
    PATH: [fx.shimDir, tools.binDir].join(delimiter),
    HOME: homeWithConfig,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    ORCA_BOARD_REAL_GIT: tools.realGitPath,
    ORCA_BOARD_NODE_BIN: process.execPath,
    ORCA_BOARD_GITLEAKS_BIN: tools.gitleaksPath,
    ORCA_BOARD_PRIVATE_GITLEAKS: validPrivateConfig,
  };

  const missingPrivate = await spawnCommand({
    bin: fx.shimGit,
    args: ["push", "origin", "main"],
    cwd: fx.localRepo,
    env: { ...fullEnv, ORCA_BOARD_PRIVATE_GITLEAKS: undefined },
  });
  expect(missingPrivate.code).not.toBe(0);
  expect(missingPrivate.stderr).toContain("ORCA_BOARD_PRIVATE_GITLEAKS");
  expect(missingPrivate.stderr).toContain("install-shims");

  const missingGitleaks = await spawnCommand({
    bin: fx.shimGit,
    args: ["push", "origin", "main"],
    cwd: fx.localRepo,
    env: { ...fullEnv, ORCA_BOARD_GITLEAKS_BIN: undefined },
  });
  expect(missingGitleaks.code).not.toBe(0);
  expect(missingGitleaks.stderr).toContain("ORCA_BOARD_GITLEAKS_BIN");
  expect(missingGitleaks.stderr).toContain("install-shims");

  const missingRealGit = await spawnCommand({
    bin: fx.shimGit,
    args: ["status", "--short"],
    cwd: fx.localRepo,
    env: { ...fullEnv, ORCA_BOARD_REAL_GIT: undefined },
  });
  expect(missingRealGit.code).not.toBe(0);
  expect(missingRealGit.stderr).toContain("ORCA_BOARD_REAL_GIT");
  expect(missingRealGit.stderr).toContain("install-shims");

  const missingNode = await spawnCommand({
    bin: fx.shimGit,
    args: ["push", "origin", "main"],
    cwd: fx.localRepo,
    env: { ...fullEnv, ORCA_BOARD_NODE_BIN: undefined },
  });
  expect(missingNode.code).not.toBe(0);
  expect(missingNode.stderr).toContain("ORCA_BOARD_NODE_BIN");
  expect(missingNode.stderr).toContain("install-shims");
});

it("gh 替身缺任何必需绝对路径时不悄悄退回 HOME 或 PATH，直接报错提示重装（#61）", async () => {
  const homeWithConfig = join(fx.tempDir, "gh-home-with-config");
  const validPrivateConfig = await prepareHomeWithValidPrivateConfig(homeWithConfig);
  const realGhDir = join(fx.tempDir, "fake-real-gh-bin");
  await mkdir(realGhDir);
  const realGhBin = join(realGhDir, "gh");
  await writeExecutableScript(realGhBin, "#!/bin/bash\necho REAL_GH_OK\n");

  const tools = await createIsolatedToolBin({
    dir: join(fx.tempDir, "gh-probe-tools"),
    hostEnv: process.env,
    includeGit: true,
    includeGitleaks: true,
  });
  if (tools.gitleaksPath === null || tools.realGitPath === null) {
    throw new Error("测试环境缺少真 git 或 gitleaks");
  }

  const baseGhEnv: Record<string, string | undefined> = {
    PATH: [realGhDir, tools.binDir].join(delimiter),
    HOME: homeWithConfig,
    ORCA_BOARD_REAL_GH: realGhBin,
    ORCA_BOARD_REAL_GIT: tools.realGitPath,
    ORCA_BOARD_GITLEAKS_BIN: tools.gitleaksPath,
    ORCA_BOARD_PRIVATE_GITLEAKS: validPrivateConfig,
  };

  const missingPrivate = await spawnCommand({
    bin: process.execPath,
    args: [OUTBOUND_GH_SCRIPT, "issue", "comment", "1", "--body", "干净正文"],
    cwd: fx.tempDir,
    env: { ...baseGhEnv, ORCA_BOARD_PRIVATE_GITLEAKS: undefined },
  });
  expect(missingPrivate.code).not.toBe(0);
  expect(missingPrivate.stderr).toContain("ORCA_BOARD_PRIVATE_GITLEAKS");
  expect(missingPrivate.stderr).toContain("install-shims");

  const missingGitleaks = await spawnCommand({
    bin: process.execPath,
    args: [OUTBOUND_GH_SCRIPT, "issue", "comment", "1", "--body", "干净正文"],
    cwd: fx.tempDir,
    env: { ...baseGhEnv, ORCA_BOARD_GITLEAKS_BIN: undefined },
  });
  expect(missingGitleaks.code).not.toBe(0);
  expect(missingGitleaks.stderr).toContain("ORCA_BOARD_GITLEAKS_BIN");
  expect(missingGitleaks.stderr).toContain("install-shims");

  const missingRealGh = await spawnCommand({
    bin: process.execPath,
    args: [OUTBOUND_GH_SCRIPT, "issue", "view", "1"],
    cwd: fx.tempDir,
    env: { ...baseGhEnv, ORCA_BOARD_REAL_GH: undefined },
  });
  expect(missingRealGh.code).not.toBe(0);
  expect(missingRealGh.stderr).toContain("ORCA_BOARD_REAL_GH");
  expect(missingRealGh.stderr).toContain("install-shims");
});

async function createMinimalPathGitShim(): Promise<{
  readonly minShimDir: string;
  readonly minShimGit: string;
  readonly realGitPath: string;
  readonly gitleaksPath: string;
  readonly privateConfig: string;
  readonly minimalEnv: Record<string, string | undefined>;
}> {
  const bashBin = await resolveSystemBashPath();
  const tools = await createIsolatedToolBin({
    dir: join(fx.tempDir, "min-path-tools"),
    hostEnv: process.env,
    includeGit: true,
    includeGitleaks: true,
  });
  if (tools.gitleaksPath === null || tools.realGitPath === null) {
    throw new Error("测试环境缺少真 git 或 gitleaks");
  }
  const privateConfig = join(fx.tempDir, "fixed-private.toml");
  await writeFile(privateConfig, buildFakePrivateConfigToml(), "utf8");
  const minShimDir = join(fx.tempDir, "only-shim-bin");
  await mkdir(minShimDir);
  const minShimGit = join(minShimDir, "git");
  await writeExecutableScript(
    minShimGit,
    [
      `#!${bashBin}`,
      `ORCA_BOARD_GIT_SHIM='${minShimGit}' \\`,
      `ORCA_BOARD_REAL_GIT='${tools.realGitPath}' \\`,
      `ORCA_BOARD_NODE_BIN='${process.execPath}' \\`,
      `ORCA_BOARD_GITLEAKS_BIN='${tools.gitleaksPath}' \\`,
      `ORCA_BOARD_PRIVATE_GITLEAKS='${privateConfig}' \\`,
      `exec '${bashBin}' '${GIT_PUSH_SHIM_SCRIPT}' "$@"`,
      "",
    ].join("\n"),
  );
  const emptyHome = join(fx.tempDir, "empty-home");
  await mkdir(emptyHome);
  return {
    minShimDir,
    minShimGit,
    realGitPath: tools.realGitPath,
    gitleaksPath: tools.gitleaksPath,
    privateConfig,
    minimalEnv: {
      PATH: minShimDir,
      HOME: emptyHome,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  };
}

it("极小 PATH（仅含替身目录）且换掉 HOME 时，git 非推送照常跑、推送照常检查并拦下密钥（#61）", async () => {
  const setup = await createMinimalPathGitShim();
  const versionRes = await spawnCommand({
    bin: setup.minShimGit,
    args: ["--version"],
    cwd: fx.localRepo,
    env: setup.minimalEnv,
  });
  expect(versionRes.code, versionRes.stderr).toBe(0);
  expect(versionRes.stdout).toMatch(/^git version\b/i);

  const cleanSha = await fx.commitFile("min-clean.txt", "极小 PATH 干净提交\n", "min clean");
  const pushClean = await spawnCommand({
    bin: setup.minShimGit,
    args: ["push", "origin", "main"],
    cwd: fx.localRepo,
    env: setup.minimalEnv,
  });
  expect(pushClean.code, pushClean.stderr).toBe(0);
  expect(await fx.remoteRef()).toBe(cleanSha);

  const fakeToken = buildFakeGitHubToken();
  await fx.commitFile("min-secret.txt", `token=${fakeToken}\n`, "min secret");
  const pushSecret = await spawnCommand({
    bin: setup.minShimGit,
    args: ["push", "origin", "main"],
    cwd: fx.localRepo,
    env: setup.minimalEnv,
  });
  expect(pushSecret.code).not.toBe(0);
  expect(pushSecret.stderr).toContain("github-pat");
  expect(await fx.remoteRef()).toBe(cleanSha);

  const directCheck = await spawnCommand({
    bin: process.execPath,
    args: [CHECK_GIT_PUSH_SCRIPT, "push", "origin", "main"],
    cwd: fx.localRepo,
    env: {
      ...setup.minimalEnv,
      ORCA_BOARD_REAL_GIT: setup.realGitPath,
      ORCA_BOARD_NODE_BIN: process.execPath,
      ORCA_BOARD_GITLEAKS_BIN: setup.gitleaksPath,
      ORCA_BOARD_PRIVATE_GITLEAKS: setup.privateConfig,
    },
  });
  expect(directCheck.code).not.toBe(0);
  expect(directCheck.stderr).toContain("github-pat");
});
