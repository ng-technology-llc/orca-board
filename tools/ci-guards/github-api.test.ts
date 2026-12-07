import { expect, it } from "vitest";
import { syncIssueLabelChangeToOpenPrs } from "../check-issue-label-sync.ts";
import {
  fetchCompareMergeBase,
  fetchFileContentAtRef,
  fetchIssueDetails,
  fetchPullRequestDetails,
  fetchPullRequestFiles,
  type GitHubApiClientOptions,
} from "./github-api.ts";

const REPO = { owner: "ng-technology-llc", repo: "orca-board" } as const;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createPrMockClient(): GitHubApiClientOptions {
  const b64Pkg = Buffer.from('{"name":"@orca-board/server"}', "utf8").toString("base64");
  const routes: readonly { readonly match: (url: string) => boolean; readonly body: unknown; readonly status?: number }[] = [
    {
      match: (u) => u.endsWith("/pulls/88"),
      body: { number: 88, body: "Closes #55", merged: false, changed_files: 2, base: { sha: "1111111", ref: "main" }, head: { sha: "2222222", ref: "feat/55" } },
    },
    {
      match: (u) => u.endsWith("/pulls/88/files?per_page=100&page=1"),
      body: [
        { filename: "apps/server/package.json", status: "modified" },
        { filename: "apps/server/src/moved.ts", previous_filename: "eslint.config.ts", status: "renamed" },
      ],
    },
    {
      match: (u) => u.endsWith("/issues/55"),
      body: { number: 55, state: "open", title: "后台服务", labels: [{ name: "ready-for-agent" }] },
    },
    {
      match: (u) => u.endsWith("/issues/404"),
      body: { message: "Not Found" },
      status: 404,
    },
    {
      match: (u) => u.endsWith("/issues/88"),
      body: { number: 88, state: "open", title: "这是一个 PR", labels: [], pull_request: {} },
    },
    {
      match: (u) => u.includes("/compare/1111111...2222222"),
      body: { merge_base_commit: { sha: "0000000" } },
    },
    {
      match: (u) => u.includes("/contents/apps/server/package.json?ref=0000000"),
      body: { type: "file", encoding: "base64", content: b64Pkg },
    },
  ];
  return {
    repo: REPO,
    token: "test-token",
    fetchImpl: (url) => {
      const hit = routes.find((r) => r.match(url));
      return Promise.resolve(
        hit !== undefined
          ? jsonResponse(hit.body, hit.status ?? 200)
          : jsonResponse({ message: "Unexpected URL" }, 404),
      );
    },
  };
}

it("fetchPullRequestDetails 与 fetchPullRequestFiles 正确解析改名两端、merge-base 与文件内容", async () => {
  const client = createPrMockClient();
  const pr = await fetchPullRequestDetails(client, 88);
  expect(pr.body).toBe("Closes #55");
  expect(pr.baseSha).toBe("1111111");

  const files = await fetchPullRequestFiles(client, 88, pr.changedFilesCount);
  expect(files.changedFiles.map((f) => `${f.status}:${f.path}`)).toEqual([
    "modified:apps/server/package.json",
    "deleted:eslint.config.ts",
    "added:apps/server/src/moved.ts",
  ]);
  expect(files.packageJsonRefMap.get("apps/server/package.json")).toEqual({
    basePath: "apps/server/package.json",
    headPath: "apps/server/package.json",
  });
  expect(await fetchCompareMergeBase(client, "1111111", "2222222")).toBe("0000000");
  expect(
    await fetchFileContentAtRef(client, "apps/server/package.json", "0000000"),
  ).toBe('{"name":"@orca-board/server"}');
});

it("fetchIssueDetails 准确区分正常工单、不存在工单与 Pull Request", async () => {
  const client = createPrMockClient();
  expect(await fetchIssueDetails(client, 55)).toEqual({
    kind: "issue",
    number: 55,
    state: "open",
    title: "后台服务",
    labels: ["ready-for-agent"],
  });
  expect(await fetchIssueDetails(client, 404)).toEqual({
    kind: "not_found",
    number: 404,
  });
  expect((await fetchIssueDetails(client, 88)).kind).toBe("pull_request");
});

function createLabelSyncMockClient(rerunCalls: string[]): GitHubApiClientOptions {
  return {
    repo: REPO,
    token: "test-token",
    fetchImpl: (url, init) => {
      if (url.includes("/pulls?state=open")) {
        return Promise.resolve(
          jsonResponse([
            { number: 91, body: "Closes #48", head: { sha: "aaaaaaa" } },
            { number: 92, body: "Closes #55", head: { sha: "bbbbbbb" } },
          ]),
        );
      }
      if (url.includes("/actions/runs?head_sha=aaaaaaa")) {
        return Promise.resolve(
          jsonResponse({
            workflow_runs: [
              { id: 1001, name: "ci", path: ".github/workflows/ci.yml", event: "pull_request", status: "completed", head_sha: "aaaaaaa" },
              { id: 1005, name: "ci", path: ".github/workflows/ci.yml", event: "pull_request", status: "completed", head_sha: "aaaaaaa" },
              { id: 1006, name: "pr-policy-guard", path: ".github/workflows/pr-policy-guard.yml", event: "pull_request_target", status: "in_progress", head_sha: "aaaaaaa" },
            ],
          }),
        );
      }
      if (init?.method === "POST" && url.endsWith("/actions/runs/1005/rerun")) {
        rerunCalls.push(url);
        return Promise.resolve(new Response("", { status: 201 }));
      }
      return Promise.resolve(jsonResponse({ message: "Unexpected" }, 500));
    },
  };
}

it("syncIssueLabelChangeToOpenPrs 仅在 bug/check-adjustment 变更时重跑关联 open PR 的最新已完成守卫与 CI", async () => {
  const rerunCalls: string[] = [];
  const client = createLabelSyncMockClient(rerunCalls);

  const ignored = await syncIssueLabelChangeToOpenPrs({
    client,
    issueNumber: 48,
    labelName: "documentation",
  });
  expect(ignored.matchedPrNumbers).toEqual([]);
  expect(ignored.triggeredRunIds).toEqual([]);

  const synced = await syncIssueLabelChangeToOpenPrs({
    client,
    issueNumber: 48,
    labelName: "bug",
  });
  expect(synced.matchedPrNumbers).toEqual([91]);
  expect(synced.triggeredRunIds).toEqual([1005]);
  expect(rerunCalls).toHaveLength(1);
  expect(synced.skippedMessages.some((m) => m.includes("in_progress"))).toBe(true);
});
