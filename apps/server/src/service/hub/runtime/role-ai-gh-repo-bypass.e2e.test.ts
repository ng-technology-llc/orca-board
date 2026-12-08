import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import {
  createAiShimE2eHarness,
  resetAiShimHarnessState,
  runShimCommand,
  type AiShimE2eHarness,
} from "./role-ai-shim.e2e-helper.ts";

let harness: AiShimE2eHarness;

beforeAll(async () => {
  harness = await createAiShimE2eHarness({ prefix: "orca-ai-gh-bypass-" });
});

afterAll(async () => {
  await harness.close();
});

beforeEach(() => {
  resetAiShimHarnessState(harness);
});

it("拒绝 orca gh 带 -R / --repo 跨仓读写或静默落入当前绑定仓库", async () => {
  const crossCases: ReadonlyArray<readonly string[]> = [
    ["issue", "comment", "97", "-R", "other-org/other-repo", "-b", "cross-repo comment"],
    ["pr", "view", "164", "--repo", "other-org/other-repo"],
    ["issue", "view", "97", "--repo=other-org/other-repo"],
    ["-R", "other-org/other-repo", "issue", "view", "97"],
  ];

  for (const args of crossCases) {
    const res = await runShimCommand(harness.ghShimPath, args, harness.repoDir, harness.roleEnv);
    expect(res.code, `跨仓参数必须被拒：gh ${args.join(" ")}`).not.toBe(0);
  }
  expect(
    harness.requests.filter((r) => r.path === "/api/front-gate/github"),
    "跨仓请求不得静默丢掉 -R/--repo 后发往当前绑定项目的前台接口",
  ).toEqual([]);
});

it("正常用法：本仓 gh issue view / pr view（含同仓 -R / --repo）经前台照常放行", async () => {
  const plainView = await runShimCommand(harness.ghShimPath, ["issue", "view", "97"], harness.repoDir, harness.roleEnv);
  expect(plainView.code, plainView.stderr).toBe(0);

  const sameRepoShort = await runShimCommand(
    harness.ghShimPath,
    ["issue", "view", "97", "-R", "acme/demo"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(sameRepoShort.code, sameRepoShort.stderr).toBe(0);

  const sameRepoLong = await runShimCommand(
    harness.ghShimPath,
    ["pr", "view", "164", "--repo", "acme/demo", "--comments"],
    harness.repoDir,
    harness.roleEnv,
  );
  expect(sameRepoLong.code, sameRepoLong.stderr).toBe(0);
  expect(harness.requests.filter((r) => r.path === "/api/front-gate/github")).toHaveLength(3);
});
