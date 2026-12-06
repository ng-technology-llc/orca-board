import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { buildFakeGitHubToken, runRealGit, spawnCommand } from "./guard-test-helpers.ts";
import {
  CHECK_GIT_PUSH_SCRIPT,
  E2E_TIMEOUT_MS,
  createGitPushFixture,
  type GitPushFixture,
} from "./guard/git-push-test-fixture.ts";

let fx: GitPushFixture;

beforeEach(async () => {
  fx = await createGitPushFixture();
});

afterEach(async () => {
  await fx.cleanup();
});

it(
  "普通 git 命令直接走快速通道不启动 Node 且保持快速",
  async () => {
    const noNodeEnv: Record<string, string | undefined> = {
      ...fx.baseEnv,
      ORCA_BOARD_NODE_BIN: join(fx.tempDir, "must-not-spawn-node"),
    };

    const start = performance.now();
    for (let i = 0; i < 15; i += 1) {
      const res = await spawnCommand({
        bin: fx.shimGit,
        args: ["rev-parse", "--is-inside-work-tree"],
        cwd: fx.localRepo,
        env: noNodeEnv,
      });
      expect(res.code).toBe(0);
      expect(res.stdout.trim()).toBe("true");
    }
    expect(performance.now() - start).toBeLessThan(1500);
  },
  E2E_TIMEOUT_MS,
);

it(
  "干净提交照常推（经替身与直接 node tools/check-git-push.ts 均通过）且删分支跳过扫描",
  async () => {
    const sha1 = await fx.commitFile("clean1.txt", "干净提交一\n", "clean 1");
    const push1 = await spawnCommand({
      bin: fx.shimGit,
      args: ["push", "origin", "main"],
      cwd: fx.localRepo,
      env: fx.baseEnv,
    });
    expect(push1.code, push1.stderr).toBe(0);
    expect(await fx.remoteRef()).toBe(sha1);

    const sha2 = await fx.commitFile("clean2.txt", "干净提交二\n", "clean 2");
    const push2 = await spawnCommand({
      bin: process.execPath,
      args: [CHECK_GIT_PUSH_SCRIPT, "push", "origin", "main"],
      cwd: fx.localRepo,
      env: fx.baseEnv,
    });
    expect(push2.code, push2.stderr).toBe(0);
    expect(await fx.remoteRef()).toBe(sha2);

    await fx.gitLocal(["checkout", "-q", "-b", "temp-del"]);
    await fx.gitLocal(["push", "-q", "origin", "temp-del"]);
    const delRes = await spawnCommand({
      bin: fx.shimGit,
      args: ["push", "origin", "--delete", "temp-del"],
      cwd: fx.localRepo,
      env: fx.baseEnv,
    });
    expect(delRes.code, delRes.stderr).toBe(0);
  },
  E2E_TIMEOUT_MS,
);

it(
  "推送提交带假密钥或假私人词时被拦（含 --no-verify 与 -o -h），不回显原值且远端不被更新",
  async () => {
    const remoteBefore = await fx.remoteRef();
    const fakeToken = buildFakeGitHubToken();
    await fx.commitFile("secret.txt", `token=${fakeToken}\n`, "add secret");

    const blockedSecret = await spawnCommand({
      bin: fx.shimGit,
      args: ["push", "origin", "main"],
      cwd: fx.localRepo,
      env: fx.baseEnv,
    });
    expect(blockedSecret.code).not.toBe(0);
    expect(blockedSecret.stderr).toContain("github-pat");
    expect(blockedSecret.stderr).toContain("默认密钥规则");
    expect(blockedSecret.stderr).toContain("已打码");
    expect(blockedSecret.stderr).not.toContain(fakeToken);
    expect(await fx.remoteRef()).toBe(remoteBefore);

    const blockedNoVerify = await spawnCommand({
      bin: fx.shimGit,
      args: ["push", "--no-verify", "origin", "main"],
      cwd: fx.localRepo,
      env: fx.baseEnv,
    });
    expect(blockedNoVerify.code).not.toBe(0);
    expect(blockedNoVerify.stderr).toContain("github-pat");
    expect(await fx.remoteRef()).toBe(remoteBefore);

    await runRealGit(
      fx.realGitPath,
      fx.remoteRepo,
      ["config", "receive.advertisePushOptions", "true"],
      fx.baseEnv,
    );
    const blockedPushOptHelp = await spawnCommand({
      bin: fx.shimGit,
      args: ["push", "-o", "-h", "--no-verify", "origin", "main"],
      cwd: fx.localRepo,
      env: fx.baseEnv,
    });
    expect(blockedPushOptHelp.code).not.toBe(0);
    expect(blockedPushOptHelp.stderr).toContain("github-pat");
    expect(await fx.remoteRef()).toBe(remoteBefore);

    await fx.gitLocal(["reset", "--hard", remoteBefore]);
    await fx.commitFile("notes.txt", "部署在 fake-host-alpha-88 上\n", "add private host");
    const blockedPrivate = await spawnCommand({
      bin: fx.shimGit,
      args: ["push", "origin", "main"],
      cwd: fx.localRepo,
      env: fx.baseEnv,
    });
    expect(blockedPrivate.code).not.toBe(0);
    expect(blockedPrivate.stderr).toContain("fake-private-host");
    expect(blockedPrivate.stderr).toContain("本机私人词规则");
    expect(blockedPrivate.stderr).not.toContain("fake-host-alpha-88");
    expect(await fx.remoteRef()).toBe(remoteBefore);
  },
  E2E_TIMEOUT_MS,
);

it(
  "新分支只查远端还没有的提交：不重复拦远端已有历史，新分支自带问题会被拦",
  async () => {
    const fakeToken = buildFakeGitHubToken();
    await fx.commitFile("legacy.txt", `legacy=${fakeToken}\n`, "legacy remote commit");
    await fx.gitLocal(["push", "-q", "origin", "main"]);

    await fx.gitLocal(["checkout", "-q", "-b", "feat/clean-new"]);
    const cleanNewSha = await fx.commitFile("feature.txt", "新分支上的干净改动\n", "clean feature");
    const pushCleanNew = await spawnCommand({
      bin: fx.shimGit,
      args: ["push", "-u", "origin", "feat/clean-new"],
      cwd: fx.localRepo,
      env: fx.baseEnv,
    });
    expect(pushCleanNew.code, pushCleanNew.stderr).toBe(0);
    expect(await fx.remoteRef("refs/heads/feat/clean-new")).toBe(cleanNewSha);

    await fx.gitLocal(["checkout", "-q", "-b", "feat/dirty-new", "main"]);
    await fx.commitFile("dirty.txt", "包含 fake-private-codename-xyz99\n", "dirty feature");
    const pushDirtyNew = await spawnCommand({
      bin: fx.shimGit,
      args: ["push", "origin", "feat/dirty-new"],
      cwd: fx.localRepo,
      env: fx.baseEnv,
    });
    expect(pushDirtyNew.code).not.toBe(0);
    expect(pushDirtyNew.stderr).toContain("fake-private-codename");
    expect(pushDirtyNew.stderr).not.toContain("fake-private-codename-xyz99");
  },
  E2E_TIMEOUT_MS,
);

it(
  "缺 gitleaks 或缺私人词配置时推送被拦，别的 git 命令不受影响",
  async () => {
    const remoteBefore = await fx.remoteRef();
    await fx.commitFile("ok.txt", "干净内容\n", "clean commit");

    const noGitleaksEnv: Record<string, string | undefined> = {
      ...fx.baseEnv,
      ORCA_BOARD_GITLEAKS_BIN: join(fx.tempDir, "no-such-gitleaks"),
    };
    expect(
      (await spawnCommand({ bin: fx.shimGit, args: ["status", "--short"], cwd: fx.localRepo, env: noGitleaksEnv }))
        .code,
    ).toBe(0);
    const pushNoGl = await spawnCommand({
      bin: fx.shimGit,
      args: ["push", "origin", "main"],
      cwd: fx.localRepo,
      env: noGitleaksEnv,
    });
    expect(pushNoGl.code).not.toBe(0);
    expect(pushNoGl.stderr).toContain("未找到 gitleaks");
    expect(await fx.remoteRef()).toBe(remoteBefore);

    const noPrivEnv: Record<string, string | undefined> = {
      ...fx.baseEnv,
      ORCA_BOARD_PRIVATE_GITLEAKS: undefined,
    };
    expect(
      (
        await spawnCommand({
          bin: fx.shimGit,
          args: ["log", "-n", "1", "--oneline"],
          cwd: fx.localRepo,
          env: noPrivEnv,
        })
      ).code,
    ).toBe(0);
    const pushNoPriv = await spawnCommand({
      bin: fx.shimGit,
      args: ["push", "origin", "main"],
      cwd: fx.localRepo,
      env: noPrivEnv,
    });
    expect(pushNoPriv.code).not.toBe(0);
    expect(pushNoPriv.stderr).toContain("缺本机私人词配置");
    expect(await fx.remoteRef()).toBe(remoteBefore);
  },
  E2E_TIMEOUT_MS,
);
