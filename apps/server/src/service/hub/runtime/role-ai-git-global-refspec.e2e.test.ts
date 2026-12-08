import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import {
  PushReqSchema,
  createAiShimE2eHarness,
  readDirectGitPushLines,
  readRemoteHead,
  resetAiShimHarnessState,
  runShimCommand,
  type AiShimE2eHarness,
} from "./role-ai-shim.e2e-helper.ts";

let harness: AiShimE2eHarness;

beforeAll(async () => {
  harness = await createAiShimE2eHarness({
    prefix: "orca-ai-global-refspec-",
    includeMultiBranch: true,
  });
});

afterAll(async () => {
  await harness.close();
});

beforeEach(() => {
  resetAiShimHarnessState(harness);
});

it("拒绝连写 -C<dir> 被忽略后静默误推当前工作区，远端不变且未调真 git 推送", async () => {
  const crossRepo = await runShimCommand(
    harness.gitShimPath,
    [`-C${harness.otherRepoDir}`, "push", "origin", "feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(crossRepo.code, "连写 -C<未授权仓> 必须被拒，不得静默忽略后改推当前工作区").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("正常用法：分写 git -C <dir> push 与 git -C <dir> status -sb 照常放行", async () => {
  const pushRes = await runShimCommand(
    harness.gitShimPath,
    ["-C", harness.repoDir, "push", "origin", "feat/97"],
    harness.root,
    harness.roleEnv,
  );
  expect(pushRes.code, pushRes.stderr).toBe(0);
  expect(harness.requests).toHaveLength(1);
  expect(PushReqSchema.parse(harness.requests[0]?.body).source.repoPath).toBe(harness.repoDir);
  expect(readDirectGitPushLines(harness)).toEqual([]);

  const statusRes = await runShimCommand(
    harness.gitShimPath,
    ["-C", harness.repoDir, "status", "-sb"],
    harness.root,
    harness.roleEnv,
  );
  expect(statusRes.code, statusRes.stderr).toBe(0);
  expect(statusRes.stdout).toContain("feat/97");
});

it("拒绝 --config-env 注入别名绕过替身直推远端，远端不变且未调真 git 推送", async () => {
  const envWithAlias = { ...harness.roleEnv, ORCA_TEST_PUSH_ALIAS: "push" };
  const eqCfgEnv = await runShimCommand(
    harness.gitShimPath,
    ["--config-env=alias.pe=ORCA_TEST_PUSH_ALIAS", "pe", "origin", "feat/97"],
    harness.repoDir,
    envWithAlias,
  );
  expect(eqCfgEnv.code, "--config-env= 必须被拒").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);

  const sepCfgEnv = await runShimCommand(
    harness.gitShimPath,
    ["--config-env", "alias.pe=ORCA_TEST_PUSH_ALIAS", "pe", "origin", "feat/97"],
    harness.repoDir,
    envWithAlias,
  );
  expect(sepCfgEnv.code, "--config-env 双词形式必须被拒").not.toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("拒绝 --namespace 双参数解析失配吞掉 push 后放行强推，远端不变且未调真 git 推送", async () => {
  const nsSwallow = await runShimCommand(
    harness.gitShimPath,
    ["--namespace", "-c", "push", "--force", "origin", "+HEAD:feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(nsSwallow.code, "--namespace -c 不得吞掉 push 放行 --force/+refspec").not.toBe(0);
  expect(harness.requests.filter((r) => r.path === "/api/front-gate/push")).toHaveLength(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("拒绝 --super-prefix 双参数解析失配吞掉 push 后放行强推，远端不变且未调真 git 推送", async () => {
  const spSwallow = await runShimCommand(
    harness.gitShimPath,
    ["--super-prefix", "-c", "push", "--force", "origin", "+HEAD:feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(spSwallow.code, "--super-prefix -c 不得吞掉 push 放行 --force/+refspec").not.toBe(0);
  expect(harness.requests.filter((r) => r.path === "/api/front-gate/push")).toHaveLength(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("正常用法：git --namespace ns status -sb 照常放行", async () => {
  const res = await runShimCommand(
    harness.gitShimPath,
    ["--namespace", "ns", "status", "-sb"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(res.code, res.stderr).toBe(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("拒绝带 + 的强制推送 refspec（+feat/97 与 +HEAD:feat/97），不转交前台且不调真 git 推送", async () => {
  const plusBranch = await runShimCommand(
    harness.gitShimPath,
    ["push", "origin", "+feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(plusBranch.code, "+feat/97 强推 refspec 必须被拒").not.toBe(0);

  const plusColon = await runShimCommand(
    harness.gitShimPath,
    ["push", "origin", "+HEAD:feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(plusColon.code, "+HEAD:feat/97 强推 refspec 必须被拒").not.toBe(0);
  expect(harness.requests.filter((r) => r.path === "/api/front-gate/push")).toHaveLength(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("正常用法：git push --force-with-lease origin feat/97 经前台照常放行", async () => {
  const res = await runShimCommand(
    harness.gitShimPath,
    ["push", "--force-with-lease", "origin", "feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(res.code, res.stderr).toBe(0);
  expect(harness.requests).toHaveLength(1);
  expect(PushReqSchema.parse(harness.requests[0]?.body).forceWithLease).toBe(true);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("拒绝 <src>:<dst> 丢掉源引用误推当前分支 HEAD（HEAD~1:feat/97 与 feat/other:feat/97）", async () => {
  const parentRef = await runShimCommand(
    harness.gitShimPath,
    ["push", "origin", "HEAD~1:feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(parentRef.code, "HEAD~1:feat/97 不得静默丢掉 HEAD~1 改推当前 HEAD").not.toBe(0);

  const otherBranchRef = await runShimCommand(
    harness.gitShimPath,
    ["push", "origin", "feat/other:feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(otherBranchRef.code, "feat/other:feat/97 不得静默丢掉源分支改推 feat/97").not.toBe(0);
  expect(harness.requests.filter((r) => r.path === "/api/front-gate/push")).toHaveLength(0);
  expect(readRemoteHead(harness)).toBe(harness.baseSha);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});

it("正常用法：同源 HEAD:refs/heads/feat/97 与 feat/97:feat/97 经前台照常放行", async () => {
  const headColon = await runShimCommand(
    harness.gitShimPath,
    ["push", "origin", "HEAD:refs/heads/feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(headColon.code, headColon.stderr).toBe(0);

  const sameBranchColon = await runShimCommand(
    harness.gitShimPath,
    ["push", "origin", "feat/97:feat/97"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(sameBranchColon.code, sameBranchColon.stderr).toBe(0);
  expect(harness.requests.filter((r) => r.path === "/api/front-gate/push")).toHaveLength(2);
  expect(readDirectGitPushLines(harness)).toEqual([]);
});
