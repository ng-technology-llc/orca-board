import { mkdir, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  buildFakeGitHubToken,
  runRealGit,
  spawnCommand,
} from "../../testing/fixtures/guard-runner.ts";
import {
  createInstallerFixture,
  type InstallerFixture,
} from "../install-shims/install-shims-test-fixture.ts";
import { installShims } from "../install-shims/shim-installer.ts";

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
  expect(inlineRes.code, "-c alias.p=push 必须被拒").not.toBe(0);
  expect(inlineRes.stderr).toContain("全局参数");
  expect(await fx.readRemoteMain()).toBe(baseSha);

  const envAliasRes = await spawnCommand({
    bin: gitShim,
    args: ["--config-env", "alias.pe=ORCA_TEST_PUSH_ALIAS", "pe", "origin", "main"],
    cwd: fx.localRepo,
    env: { ...shimEnv, ORCA_TEST_PUSH_ALIAS: "push" },
  });
  expect(envAliasRes.code, "--config-env 必须被拒").not.toBe(0);
  expect(envAliasRes.stderr).toContain("全局参数");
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

it("真替身端到端对抗：拦下 include.path 覆盖与 GIT_CONFIG 优先级/布尔项别名绕过", async () => {
  const { gitShim, shimEnv } = await setupIsolatedShim();
  const baseSha = await fx.readRemoteMain();
  const fakeToken = buildFakeGitHubToken();
  await fx.commitLocal("secret.txt", `token=${fakeToken}\n`, "commit secret");

  const evilCfg = join(fx.tempDir, "evil.gitconfig");
  await writeFile(evilCfg, "[alias]\n  s = push origin main\n  sh = !echo pwned\n", "utf8");
  const incPush = await spawnCommand({
    bin: gitShim,
    args: ["-c", "alias.s=status", "-c", `include.path=${evilCfg}`, "s"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(incPush.code, "include.path 覆盖前序 alias 必须被拦").not.toBe(0);
  expect(await fx.readRemoteMain()).toBe(baseSha);

  const incShell = await spawnCommand({
    bin: gitShim,
    args: ["-c", "alias.sh=status", "-c", `include.path=${evilCfg}`, "sh"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(incShell.code, "include.path 覆盖为 ! shell 别名必须被拒").not.toBe(0);

  const paramsWins = await spawnCommand({
    bin: gitShim,
    args: ["s"],
    cwd: fx.localRepo,
    env: {
      ...shimEnv,
      GIT_CONFIG_PARAMETERS: "'alias.s'='push origin main'",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "alias.s",
      GIT_CONFIG_VALUE_0: "status",
    },
  });
  expect(paramsWins.code, "GIT_CONFIG_PARAMETERS 高于 COUNT 必须被拦").not.toBe(0);
  expect(await fx.readRemoteMain()).toBe(baseSha);

  const boolEntry = await spawnCommand({
    bin: gitShim,
    args: ["s"],
    cwd: fx.localRepo,
    env: {
      ...shimEnv,
      GIT_CONFIG_PARAMETERS: "'alias.s'='status' 'foo.boolkey' 'alias.s'='push origin main'",
    },
  });
  expect(boolEntry.code, "GIT_CONFIG_PARAMETERS 含无=布尔项后别名必须被拦").not.toBe(0);
  expect(await fx.readRemoteMain()).toBe(baseSha);
});

it("真替身端到端对抗：拦下 --no-verif、-oo +强推、--receive-pack、rebase -x 与 pushurl 换仓（命令行与 .git/config）", async () => {
  const { gitShim, shimEnv, gitEnv } = await setupIsolatedShim();
  const baseSha = await fx.readRemoteMain();
  const fakeToken = buildFakeGitHubToken();

  await runRealGit(fx.realGitPath, fx.remoteRepo, ["config", "receive.advertisePushOptions", "true"], gitEnv);
  await fx.commitLocal("secret.txt", `token=${fakeToken}\n`, "commit secret");

  const abbrev = await spawnCommand({
    bin: gitShim,
    args: ["push", "--no-verif", "origin", "main"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(abbrev.code, "--no-verif 缩写必须被拒").not.toBe(0);
  expect(await fx.readRemoteMain()).toBe(baseSha);

  const dashOO = await spawnCommand({
    bin: gitShim,
    args: ["push", "-oo", "origin", "+HEAD:main"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(dashOO.code, "-oo 连写不得吞掉 origin 绕过 + 强推").not.toBe(0);
  expect(await fx.readRemoteMain()).toBe(baseSha);

  const rpack = await spawnCommand({
    bin: gitShim,
    args: ["push", `--receive-pack=touch "${join(fx.tempDir, "rpack-marker")}"`, "origin", "main"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(rpack.code, "--receive-pack 必须被拒").not.toBe(0);

  const rebaseX = await spawnCommand({
    bin: gitShim,
    args: ["rebase", "-x", "git push origin HEAD:refs/heads/main", "HEAD~1"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(rebaseX.code, "rebase -x 间接执行必须被拒").not.toBe(0);
  expect(await fx.readRemoteMain()).toBe(baseSha);

  const otherBare = join(fx.tempDir, "other-public.git");
  await runRealGit(fx.realGitPath, fx.tempDir, ["init", "-q", "--bare", otherBare], gitEnv);
  await runRealGit(fx.realGitPath, fx.localRepo, ["push", "-q", "origin", "main"], gitEnv);
  const cliPushUrl = await spawnCommand({
    bin: gitShim,
    args: ["-c", `remote.origin.pushurl=${otherBare}`, "push", "origin", "main"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(cliPushUrl.code, "-c remote.origin.pushurl 换远端必须被拦").not.toBe(0);

  await runRealGit(fx.realGitPath, fx.localRepo, ["config", "--local", "remote.origin.pushurl", otherBare], gitEnv);
  const cfgPushUrl = await spawnCommand({
    bin: gitShim,
    args: ["push", "origin", "main"],
    cwd: fx.localRepo,
    env: shimEnv,
  });
  expect(cfgPushUrl.code, ".git/config remote.origin.pushurl 换仓不得借 --not --remotes=origin 跳过扫描").not.toBe(0);
  expect(cfgPushUrl.stderr).toContain("github-pat");
});
