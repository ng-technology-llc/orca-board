// #533（#426 第 3 张小单）验收：issues.get 看单张工单。夹具见 issues-api-test-fixture.ts。
import { expect, it } from "vitest";
import { expectMatchesIssuesContract, hasTimestamp, leaves, objectHolding } from "./issues-api-answer-test-fixture.ts";
import { isoDaysAgo, issueUrl, openIssue, prUrl, type FakeGhData } from "./issues-api-gh-test-fixture.ts";
import { callIssues, withIssuesEnv } from "./issues-api-test-fixture.ts";

const BODY = "## Goal\n\nMake the widget list **load faster**.\n\n- [ ] step one\n- [x] step two\n";
const COMMENTS = [
  { author: "reviewer-bot", createdAt: isoDaysAgo(2), body: "Looks good, one nit:\n\n```ts\nconst x = 1;\n```" },
  { author: "maintainer", createdAt: isoDaysAgo(1), body: "Please also cover the empty state." },
] as const;

const DATA: FakeGhData = {
  mode: "ok",
  issues: [openIssue(4, { title: "Speed up widget list", labels: ["perf"], body: BODY, comments: COMMENTS }), openIssue(5)],
  prs: [{ number: 104, state: "OPEN", isDraft: false, closes: [4] }],
};

it("#533 第 4 条 issues.get 返回正文原文、留言（作者、时间、原文）、PR 和工作组", async () => {
  await withIssuesEnv({
    members: [{ address: "t4", kind: "claude", group: "wk-4", waiting: true }],
    data: DATA,
  }, async ({ server, projectIds, idOf }) => {
    const reply = await callIssues(server, "get", { projectId: projectIds.repo, number: 4 });
    expect(reply.status, reply.text.slice(0, 400)).toBe(200);
    await expectMatchesIssuesContract("get", reply.json);
    const all = leaves(reply.json);
    expect(all).toContain(4);
    expect(all).toContain("Speed up widget list");
    expect(all).toContain(issueUrl(4));
    expect(all).toContain("perf");
    expect(all).toContain(BODY);
    for (const c of COMMENTS) {
      const comment = objectHolding(reply.json, c.body);
      expect(comment, `comment by ${c.author}`).not.toBeNull();
      expect(leaves(comment)).toContain(c.author);
      expect(hasTimestamp(comment, c.createdAt)).toBe(true);
    }
    const pr = objectHolding(reply.json, prUrl(104));
    expect(pr, "PR 104").not.toBeNull();
    expect(Object.values(pr ?? {})).toContain(104);
    const crew = objectHolding(reply.json, "wk-4");
    expect(crew, "work group wk-4").not.toBeNull();
    expect(Object.values(objectHolding(crew, idOf("t4")) ?? {})).toContain("waiting");
  });
});

it("#533 第 4 条 工单号不存在时 issues.get 报「找不到」类的错，不报 500", async () => {
  await withIssuesEnv({ members: [], data: DATA }, async ({ server, projectIds }) => {
    const reply = await callIssues(server, "get", { projectId: projectIds.repo, number: 9999 });
    expect(reply.status, reply.text.slice(0, 400)).not.toBe(500);
    expect(reply.status).toBeGreaterThanOrEqual(400);
    expect(reply.status === 404 || /not[_ ]?found/iu.test(reply.text), reply.text.slice(0, 400)).toBe(true);
  });
});
