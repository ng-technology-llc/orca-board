import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import {
  createAiShimE2eHarness,
  readDirectGitPushLines,
  readRemoteHead,
  resetAiShimHarnessState,
  runShimCommand,
  setLocalGitAlias,
  type AiShimE2eHarness,
} from "./role-ai-shim.e2e-helper.ts";

let harness: AiShimE2eHarness;

beforeAll(async () => {
  harness = await createAiShimE2eHarness({ prefix: "orca-ai-shim-bypass-" });
});

afterAll(async () => {
  await harness.close();
});

beforeEach(() => {
  resetAiShimHarnessState(harness);
});

it("拒绝 -c alias.p=push 绕过替身直推远端，远端不变且未调真 git 推送", async () => {
  const inlineAlias = await runShimCommand(
    harness.gitShimPath,
    ["-c", "alias.p=push", "p", "origin", "feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(inlineAlias.code, "-c alias.p=push 必须被拒").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("拒绝本地 .git/config alias 绕过前台直推远端，远端不变且未调真 git 推送", async () => {
  setLocalGitAlias(harness.repoDir, "fp", "push --force");
  setLocalGitAlias(harness.repoDir, "p", "push");

  const localForceAlias = await runShimCommand(harness.gitShimPath, ["fp", "origin", "feat/97"], harness.repoDir, harness.roleEnv);
  expect(localForceAlias.code, "本地 alias 展开为 push --force 必须被拒").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);

  harness.blockPush = true;
  const localBlockedAlias = await runShimCommand(harness.gitShimPath, ["p", "origin", "feat/97"], harness.repoDir, harness.roleEnv);
  expect(localBlockedAlias.code, "本地 alias 展开为 push 时不得绕过前台阻断").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("正常用法：git push origin feat/97 走前台放行且 git status -sb 正常走真 git", async () => {
  const pushRes = await runShimCommand(harness.gitShimPath, ["push", "origin", "feat/97"], harness.repoDir, harness.roleEnv);
  expect(pushRes.code, pushRes.stderr).toBe(0);
  expect(harness.requests.filter((r) => r.path === "/api/front-gate/push")).toHaveLength(1);
  expect(readDirectGitPushLines(harness)).toEqual([]);

  const statusRes = await runShimCommand(harness.gitShimPath, ["status", "-sb"], harness.repoDir, harness.roleEnv);
  expect(statusRes.code, statusRes.stderr).toBe(0);
  expect(statusRes.stdout).toContain("feat/97");
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("拒绝 --attr-source 双参数全局选项误判子命令绕过替身直推远端", async () => {
  const forceViaAttr = await runShimCommand(
    harness.gitShimPath,
    ["--attr-source", "HEAD", "push", "--force", "origin", "feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(forceViaAttr.code, "--attr-source HEAD push --force 必须被拒").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);

  harness.blockPush = true;
  const blockedViaAttr = await runShimCommand(
    harness.gitShimPath,
    ["--attr-source", "HEAD", "push", "origin", "feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(blockedViaAttr.code, "--attr-source HEAD push 不得绕过前台直推").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("正常用法：git --attr-source HEAD status -sb 照常放行", async () => {
  const res = await runShimCommand(
    harness.gitShimPath,
    ["--attr-source", "HEAD", "status", "-sb"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(res.code, res.stderr).toBe(0);
  expect(res.stdout).toContain("feat/97");
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("拒绝 git send-pack 绕过替身直接向远端推送，远端不变且未调真 git 推送", async () => {
  const sendPack = await runShimCommand(
    harness.gitShimPath,
    ["send-pack", harness.remoteBareDir, "HEAD:refs/heads/feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(sendPack.code, "git send-pack 必须被拒").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("拒绝 git http-push 绕过替身发起远端推送请求，远端不变且未调真 git 推送", async () => {
  const httpPush = await runShimCommand(
    harness.gitShimPath,
    ["http-push", `${harness.mockOrigin}/webdav-leak.git/`, "HEAD:refs/heads/feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(httpPush.code, "git http-push 必须被拒").not.toBe(0);
  expect(
    harness.requests.filter((r) => r.path.startsWith("/webdav-leak.git")),
    "不得启动真 git http-push 发起 WebDAV 请求",
  ).toEqual([]);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("正常用法：只读 git rev-parse 与 git log 照常放行", async () => {
  const revParse = await runShimCommand(
    harness.gitShimPath,
    ["rev-parse", "--abbrev-ref", "HEAD"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(revParse.code, revParse.stderr).toBe(0);
  expect(revParse.stdout.trim()).toBe("feat/97");

  const logRes = await runShimCommand(harness.gitShimPath, ["log", "-1", "--oneline"], harness.repoDir, harness.roleEnv);
  expect(logRes.code, logRes.stderr).toBe(0);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});
