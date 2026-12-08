import { mkdir, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  buildFakeGitHubToken,
  runRealGit,
  spawnCommand,
} from "./guard-test-helpers.ts";
import {
  createInstallerFixture,
  type InstallerFixture,
} from "./guard/install-shims-test-fixture.ts";
import { installShims } from "./guard/shim-installer.ts";

let fx: InstallerFixture;

beforeEach(async () => {
  fx = await createInstallerFixture();
});

afterEach(async () => {
  await fx.cleanup();
});

async function setupIsolatedShim(): Promise<{
  readonly gitShim: string;
  readonly globalConfigPath: string;
  readonly shimEnv: Record<string, string | undefined>;
  readonly gitEnv: Record<string, string | undefined>;
}> {
  const fakeHome = join(fx.tempDir, "isolated-home");
  await mkdir(fakeHome, { recursive: true });
  const globalConfigPath = join(fakeHome, ".gitconfig");
  await writeFile(globalConfigPath, "", "utf8");

  const installed = await installShims({
    binDir: fx.binDir,
    installDir: fx.installDir,
    realGit: fx.realGitPath,
    realGh: fx.realGhPath,
    gitleaksBin: fx.gitleaksPath,
    privateConfig: fx.privateConfigPath,
    env: {
      HOME: fakeHome,
      PATH: fx.toolBinDir,
      GIT_CONFIG_GLOBAL: globalConfigPath,
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
  return {
    gitShim: installed.gitShimPath,
    globalConfigPath,
    shimEnv: {
      HOME: fakeHome,
      PATH: [fx.binDir, fx.toolBinDir].join(delimiter),
      GIT_CONFIG_GLOBAL: globalConfigPath,
      GIT_CONFIG_NOSYSTEM: "1",
      ORCA_BOARD_GIT_SHIM: installed.gitShimPath,
    },
    gitEnv: {
      HOME: fakeHome,
      PATH: fx.toolBinDir,
      GIT_CONFIG_GLOBAL: globalConfigPath,
      GIT_CONFIG_NOSYSTEM: "1",
    },
  };
}

it("真实 git 替身拦下别名绕过（-c、--config-env、仓库配置、全局配置）并放行干净别名推送", async () => {
  const { gitShim, globalConfigPath, shimEnv, gitEnv } = await setupIsolatedShim();
  const baseSha = await fx.readRemoteMain();
  const fakeToken = buildFakeGitHubToken();

  await fx.commitLocal("leak.txt", `token=${fakeToken}\n`, "add secret");
  await runRealGit(fx.realGitPath, fx.localRepo, ["config", "--local", "alias.rp", "push"], gitEnv);
  await writeFile(globalConfigPath, "[alias]\n  gp = push origin main\n", "utf8");

  const inlineRes = await spawnCommand({
    bin: gitShim,
    args: ["-c", "alias.p=push", "p", "origin", "main"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(inlineRes.code, "-c alias.p=push 含密钥必须被拦").not.toBe(0);
  expect(inlineRes.stderr).toContain("github-pat");
  expect(await fx.readRemoteMain()).toBe(baseSha);

  const envAliasRes = await spawnCommand({
    bin: gitShim,
    args: ["--config-env", "alias.pe=ORCA_TEST_PUSH_ALIAS", "pe", "origin", "main"],
    cwd: fx.localRepo,
    env: { ...shimEnv, ORCA_TEST_PUSH_ALIAS: "push" },
  });
  expect(envAliasRes.code, "--config-env 别名含密钥必须被拦").not.toBe(0);
  expect(envAliasRes.stderr).toContain("github-pat");
  expect(await fx.readRemoteMain()).toBe(baseSha);

  const localAliasRes = await spawnCommand({
    bin: gitShim,
    args: ["rp", "origin", "main"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(localAliasRes.code, "仓库配置别名含密钥必须被拦").not.toBe(0);
  expect(localAliasRes.stderr).toContain("github-pat");
  expect(await fx.readRemoteMain()).toBe(baseSha);

  const globalAliasRes = await spawnCommand({
    bin: gitShim,
    args: ["gp"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(globalAliasRes.code, "全局配置别名含密钥必须被拦").not.toBe(0);
  expect(globalAliasRes.stderr).toContain("github-pat");
  expect(await fx.readRemoteMain()).toBe(baseSha);

  // Clean commit pushed via local alias should succeed
  await runRealGit(fx.realGitPath, fx.localRepo, ["reset", "--hard", baseSha], gitEnv);
  const cleanSha = await fx.commitLocal("clean.txt", "干净提交\n", "clean commit");
  const cleanAliasRes = await spawnCommand({
    bin: gitShim,
    args: ["rp", "origin", "main"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(cleanAliasRes.code, cleanAliasRes.stderr).toBe(0);
  expect(await fx.readRemoteMain()).toBe(cleanSha);
});

it("真实 git 替身直接拒绝 ! shell 别名、send-pack、http-push 与 + 强推 refspec", async () => {
  const { gitShim, shimEnv, gitEnv } = await setupIsolatedShim();
  const baseSha = await fx.readRemoteMain();
  await fx.commitLocal("clean.txt", "改动\n", "commit for bypass attempts");

  await runRealGit(
    fx.realGitPath,
    fx.localRepo,
    ["config", "--local", "alias.bang", "!git push origin main"],
    gitEnv,
  );
  const bangRes = await spawnCommand({
    bin: gitShim,
    args: ["bang"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(bangRes.code, "! shell 别名必须被拒").not.toBe(0);
  expect(bangRes.stderr).toContain("shell 别名");
  expect(await fx.readRemoteMain()).toBe(baseSha);

  const sendPackRes = await spawnCommand({
    bin: gitShim,
    args: ["send-pack", fx.remoteRepo, "HEAD:refs/heads/main"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(sendPackRes.code, "send-pack 必须被拒").not.toBe(0);
  expect(sendPackRes.stderr).toContain("send-pack");
  expect(await fx.readRemoteMain()).toBe(baseSha);

  const httpPushRes = await spawnCommand({
    bin: gitShim,
    args: ["http-push", "https://example.invalid/repo.git", "HEAD"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(httpPushRes.code, "http-push 必须被拒").not.toBe(0);
  expect(httpPushRes.stderr).toContain("http-push");
  expect(await fx.readRemoteMain()).toBe(baseSha);

  const forceRefspecRes = await spawnCommand({
    bin: gitShim,
    args: ["push", "origin", "+HEAD:refs/heads/main"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(forceRefspecRes.code, "+ 强推 refspec 必须被拒").not.toBe(0);
  expect(forceRefspecRes.stderr).toContain("强推");
  expect(await fx.readRemoteMain()).toBe(baseSha);
});
