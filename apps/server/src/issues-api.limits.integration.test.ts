import {
  GITHUB_UNAVAILABLE_ERROR,
  ISSUES_LIST_MAX_ITEMS,
  ListIssuesOutputSchema,
} from "@orca-board/contract";
import { expect, it } from "vitest";
import { openIssue, type FakeIssue } from "./testing/issues-api-gh-test-fixture.ts";
import { callIssues, withIssuesEnv } from "./testing/issues-api-test-fixture.ts";

function makeOpenIssues(count: number): FakeIssue[] {
  return [...Array(count).keys()].map((idx) => openIssue(idx + 1));
}

it("returns all 130 open issues with truncated=false in exactly 3 gh calls", async () => {
  await withIssuesEnv(
    { members: [], data: { mode: "ok", issues: makeOpenIssues(130), prs: [] } },
    async ({ server, projectIds, gh }) => {
      const before = gh.calls().length;
      const reply = await callIssues(server, "list", { projectId: projectIds.repo });
      expect(reply.status, reply.text.slice(0, 300)).toBe(200);
      const parsed = ListIssuesOutputSchema.parse(reply.json);
      expect(parsed.truncated).toBe(false);
      expect(parsed.groups.flatMap((g) => g.issues)).toHaveLength(130);
      expect(gh.calls().length - before).toBe(3);
    },
  );
});

it("sets truncated=true when open issues hit the 1000-item cap in exactly 3 gh calls", async () => {
  await withIssuesEnv(
    {
      members: [],
      data: { mode: "ok", issues: makeOpenIssues(ISSUES_LIST_MAX_ITEMS + 5), prs: [] },
    },
    async ({ server, projectIds, gh }) => {
      const before = gh.calls().length;
      const reply = await callIssues(server, "list", { projectId: projectIds.repo });
      expect(reply.status, reply.text.slice(0, 300)).toBe(200);
      const parsed = ListIssuesOutputSchema.parse(reply.json);
      expect(parsed.truncated).toBe(true);
      expect(parsed.groups.flatMap((g) => g.issues)).toHaveLength(ISSUES_LIST_MAX_ITEMS);
      expect(gh.calls().length - before).toBe(3);
    },
  );
});

it("returns the contract-declared HTTP status for GITHUB_UNAVAILABLE reasons", async () => {
  const expectedStatus = GITHUB_UNAVAILABLE_ERROR.GITHUB_UNAVAILABLE.status;
  await withIssuesEnv(
    { members: [], data: { mode: "no_access", issues: [], prs: [] } },
    async ({ server, projectIds }) => {
      const localReply = await callIssues(server, "list", { projectId: projectIds.localRepo });
      const noAccessReply = await callIssues(server, "list", { projectId: projectIds.repo });
      expect(localReply.status).toBe(expectedStatus);
      expect(noAccessReply.status).toBe(expectedStatus);
    },
  );
});
