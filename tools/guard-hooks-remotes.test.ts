import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { buildFakeGitHubToken, spawnCommand } from "./guard-test-helpers.ts";
import {
  E2E_TIMEOUT_MS,
  createHooksTestFixture,
  type HooksTestFixture,
} from "./guard/hooks-test-fixture.ts";

let fx: HooksTestFixture;
let publicRemote: string;
const ZERO_SHA = "0".repeat(40);

async function setupDualRemotes(): Promise<{ readonly baseSha: string }> {
  const privateRemote = join(fx.tempDir, "private.git");
  publicRemote = join(fx.tempDir, "public.git");
  await mkdir(privateRemote);
  await mkdir(publicRemote);
  await fx.git(["init", "--bare", "-q", "-b", "main"], privateRemote);
  await fx.git(["init", "--bare", "-q", "-b", "main"], publicRemote);
  await fx.git(["remote", "add", "private", privateRemote]);
  await fx.git(["remote", "add", "public", publicRemote]);
  await fx.git(["push", "-q", "private", "main"]);
  await fx.git(["push", "-q", "public", "main"]);
  return { baseSha: await fx.git(["rev-parse", "HEAD"]) };
}

beforeEach(async () => {
  fx = await createHooksTestFixture();
});

afterEach(async () => {
  await fx.cleanup();
});

it(
  "拦下多远端跨推与直推网址，rebase 到远端已有 main 后强推放行（#51 第 4 条）",
  async () => {
    const fakeToken = buildFakeGitHubToken();
    const { baseSha } = await setupDualRemotes();

    await fx.git(["checkout", "-q", "-b", "secret-branch"]);
    const secretSha = await fx.commitFile("s4.txt", `token=${fakeToken}\n`, "only on private");
    await fx.git(["push", "-q", "private", "secret-branch"]);

    const pushToPublic = await fx.runPrePush({
      remote: "public",
      url: publicRemote,
      refName: "refs/heads/secret-branch",
      newSha: secretSha,
      oldSha: ZERO_SHA,
    });
    expect(pushToPublic.code, "已在 private 远端的提交推到 public 时应被拦").not.toBe(0);

    const pushToDirectUrl = await fx.runPrePush({
      remote: publicRemote,
      url: publicRemote,
      refName: "refs/heads/secret-branch",
      newSha: secretSha,
      oldSha: ZERO_SHA,
    });
    expect(pushToDirectUrl.code, "直接推网址时应全扫并拦下").not.toBe(0);

    await fx.git(["checkout", "-q", "-b", "feat-rebase", baseSha]);
    const oldBranchSha = await fx.commitFile("r1.txt", "分支原提交\n", "feat old");
    await fx.git(["push", "-q", "public", "feat-rebase"]);

    await fx.git(["checkout", "-q", "main"]);
    await fx.commitFile("upstream.txt", "上游已合入\n", "already on public main", "fake-host-alpha-88");
    await fx.git(["push", "-q", "public", "main"]);

    await fx.git(["checkout", "-q", "feat-rebase"]);
    await fx.git(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "rebase", "-q", "main"]);
    const rebasedSha = await fx.git(["rev-parse", "HEAD"]);
    const forcePush = await fx.runPrePush({
      remote: "public",
      url: publicRemote,
      refName: "refs/heads/feat-rebase",
      newSha: rebasedSha,
      oldSha: oldBranchSha,
    });
    expect(
      forcePush.code,
      `rebase 后强推不应重扫远端 main 已有提交：${forcePush.stderr}`,
    ).toBe(0);
  },
  E2E_TIMEOUT_MS,
);

async function createAnnotatedTag(
  tagName: string,
  target: string,
  message: string,
): Promise<string> {
  await fx.git([
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "tag",
    "-a",
    tagName,
    target,
    "-m",
    message,
  ]);
  return fx.git(["rev-parse", `refs/tags/${tagName}`]);
}

it(
  "拦下提交作者隐私、附注标签说明与直指文件对象的标签（#51 第 5 条）",
  async () => {
    const fakeToken = buildFakeGitHubToken();
    const { baseSha } = await setupDualRemotes();

    const authorSha = await fx.commitFile("clean5.txt", "完全干净\n", "clean message", "fake-host-alpha-88");
    const pushAuthor = await fx.runPrePush({
      remote: "public",
      url: publicRemote,
      newSha: authorSha,
      oldSha: baseSha,
    });
    expect(pushAuthor.code, "提交作者名含私人词应被拦").not.toBe(0);
    await fx.git(["reset", "--hard", baseSha]);

    const tagMsgSha = await createAnnotatedTag("v-secret-msg", baseSha, `release note token=${fakeToken}`);
    expect(
      (
        await fx.runPrePush({
          remote: "public",
          url: publicRemote,
          refName: "refs/tags/v-secret-msg",
          newSha: tagMsgSha,
          oldSha: ZERO_SHA,
        })
      ).code,
      "附注标签说明含假密钥应被拦",
    ).not.toBe(0);

    const blobRes = await spawnCommand({
      bin: fx.realGitPath,
      args: ["hash-object", "-w", "--stdin"],
      cwd: fx.repoDir,
      env: fx.baseEnv,
      stdin: `token=${fakeToken}\n`,
    });
    expect(blobRes.code).toBe(0);
    const tagBlobSha = await createAnnotatedTag("v-secret-blob", blobRes.stdout.trim(), "clean tag msg");
    expect(
      (
        await fx.runPrePush({
          remote: "public",
          url: publicRemote,
          refName: "refs/tags/v-secret-blob",
          newSha: tagBlobSha,
          oldSha: ZERO_SHA,
        })
      ).code,
      "直指含密钥 blob 对象的标签应被拦",
    ).not.toBe(0);
  },
  E2E_TIMEOUT_MS,
);
