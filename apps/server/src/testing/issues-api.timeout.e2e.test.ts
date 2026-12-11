// #533（#426 第 3 张小单）验收第 6 条的超时一项：gh 一直不回话时，两条接口报错带 timeout，不是 500。
// 要等后台的 gh 超时，所以放在 e2e（20 秒）里；后台默认超时若不够短，在夹具的 SHORT_GH_TIMEOUT_TOML 里调短。
import { expect, it } from "vitest";
import { EXPECTED_ERROR, errorShape } from "./issues-api-answer-test-fixture.ts";
import { openIssue } from "./issues-api-gh-test-fixture.ts";
import { SHORT_GH_TIMEOUT_TOML, callIssues, withIssuesEnv } from "./issues-api-test-fixture.ts";

it("#533 第 6 条 gh 超时：两条接口报错带 timeout，不是 500", async () => {
  await withIssuesEnv({
    members: [],
    data: { mode: "timeout", issues: [openIssue(4)], prs: [] },
    configToml: SHORT_GH_TIMEOUT_TOML,
  }, async ({ server, projectIds }) => {
    const [list, get] = await Promise.all([
      callIssues(server, "list", { projectId: projectIds.repo }),
      callIssues(server, "get", { projectId: projectIds.repo, number: 4 }),
    ]);
    expect(errorShape(list, "timeout")).toEqual(EXPECTED_ERROR);
    expect(errorShape(get, "timeout")).toEqual(EXPECTED_ERROR);
  });
});
