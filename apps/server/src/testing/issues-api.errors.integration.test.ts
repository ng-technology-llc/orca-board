// #533（#426 第 3 张小单）验收：不在 GitHub 上的项目、gh 用不了、没凭证时，两条接口怎么报错。夹具见 issues-api-test-fixture.ts。
import { expect, it } from "vitest";
import { EXPECTED_ERROR, errorShape } from "./issues-api-answer-test-fixture.ts";
import { openIssue, type FakeGhData, type FakeGhMode } from "./issues-api-gh-test-fixture.ts";
import { callIssues, withIssuesEnv } from "./issues-api-test-fixture.ts";

const DATA: FakeGhData = { mode: "ok", issues: [openIssue(4)], prs: [] };

it("#533 第 5 条 本地项目和「其他」调 issues.list / issues.get 都报错，原因 not_on_github", async () => {
  await withIssuesEnv({ members: [], data: DATA }, async ({ server, projectIds }) => {
    for (const projectId of [projectIds.localRepo, projectIds.other]) {
      expect(errorShape(await callIssues(server, "list", { projectId }), "not_on_github")).toEqual(EXPECTED_ERROR);
      expect(errorShape(await callIssues(server, "get", { projectId, number: 4 }), "not_on_github")).toEqual(EXPECTED_ERROR);
    }
  });
});

it("#533 第 6 条 gh 没装：两条接口报错带 gh_not_found，不是 500", async () => {
  await withIssuesEnv({ members: [], data: DATA, ghInstalled: false }, async ({ server, projectIds }) => {
    expect(errorShape(await callIssues(server, "list", { projectId: projectIds.repo }), "gh_not_found")).toEqual(EXPECTED_ERROR);
    expect(errorShape(await callIssues(server, "get", { projectId: projectIds.repo, number: 4 }), "gh_not_found")).toEqual(EXPECTED_ERROR);
  });
});

const FAILURES: readonly { mode: FakeGhMode; reason: string; label: string }[] = [
  { mode: "not_logged_in", reason: "not_logged_in", label: "没登录" },
  { mode: "no_access", reason: "no_access", label: "没权限" },
];

it.each(FAILURES)("#533 第 6 条 gh $label：两条接口报错带 $reason，不是 500", async ({ mode, reason }) => {
  await withIssuesEnv({ members: [], data: { ...DATA, mode } }, async ({ server, projectIds }) => {
    expect(errorShape(await callIssues(server, "list", { projectId: projectIds.repo }), reason)).toEqual(EXPECTED_ERROR);
    expect(errorShape(await callIssues(server, "get", { projectId: projectIds.repo, number: 4 }), reason)).toEqual(EXPECTED_ERROR);
  });
});

it("#533 第 7 条 两条接口要登录：没带凭证、凭证不对都被拒（401）", async () => {
  await withIssuesEnv({ members: [], data: DATA }, async ({ server, projectIds }) => {
    for (const token of [null, "not-a-real-token"]) {
      const list = await callIssues(server, "list", { projectId: projectIds.repo }, token);
      const get = await callIssues(server, "get", { projectId: projectIds.repo, number: 4 }, token);
      expect(list.status, list.text.slice(0, 200)).toBe(401);
      expect(get.status, get.text.slice(0, 200)).toBe(401);
    }
  });
});
