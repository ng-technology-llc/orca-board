import { ISSUES_LIST_MAX_ITEMS, type ListAgentsOutput, type ProjectId } from "@orca-board/contract";
import { expect, it, vi } from "vitest";
import type { GithubReadResult } from "../adapters/github-cli-rules.ts";
import { createIssuesService } from "./issues-service.ts";

const REPO_PROJECT_ID: ProjectId = "repo:0123456789abcdef0123456789abcdef";
const LOCAL_PROJECT_ID: ProjectId = "local:m1:0123456789abcdef0123456789abcdef";
const NOW = new Date("2026-12-11T12:00:00Z");

function makeSnapshot(): ListAgentsOutput {
  return {
    serverTime: NOW.toISOString(),
    latestSeq: 1,
    projects: [
      {
        kind: "remote_repo",
        id: REPO_PROJECT_ID,
        machineCode: null,
        name: "widgets",
        agents: [
          {
            id: "m1:t4", terminalId: "m1:t4", machineCode: "m1", machineLabel: "local",
            projectId: REPO_PROJECT_ID, name: "claude-t4", parentTerminalId: null, roleLabel: null,
            groupLabel: "wk-4", provider: "claude_code", status: "waiting", waitingKind: "approval",
            statusSince: NOW.toISOString(), activity: null, turnSeq: 0,
          },
        ],
      },
    ],
  };
}

function makeRawOpenIssues(count: number) {
  return [...Array(count).keys()].map((idx) => ({
    number: idx + 1,
    title: `Open issue ${String(idx + 1)}`,
    url: `https://github.com/acme/widgets/issues/${String(idx + 1)}`,
    state: "OPEN",
    labels: [],
    updatedAt: "2026-12-11T10:00:00Z",
    closedAt: null,
  }));
}

function makeRawOpenPrs(count: number) {
  return [...Array(count).keys()].map((idx) => ({
    number: 5_000 + idx,
    url: `https://github.com/acme/widgets/pull/${String(5_000 + idx)}`,
    isDraft: false,
    closingIssuesReferences: [],
  }));
}

it("returns not_on_github without calling gh for local, other, or non-github remotes", async () => {
  const readJson = vi.fn<(remote: string, args: readonly string[]) => Promise<GithubReadResult>>();
  const service = createIssuesService({
    boardService: { listAgents: () => makeSnapshot() },
    projectResolver: {
      lookupRemoteRepo: (id) =>
        Promise.resolve(id === REPO_PROJECT_ID ? "gitlab.com/acme/widgets" : null),
    },
    githubCli: { readJson },
    now: () => NOW,
  });

  expect(await service.listIssues({ projectId: LOCAL_PROJECT_ID })).toEqual({
    ok: false, code: "GITHUB_UNAVAILABLE", reason: "not_on_github",
  });
  expect(await service.getIssue({ projectId: "other", number: 1 })).toEqual({
    ok: false, code: "GITHUB_UNAVAILABLE", reason: "not_on_github",
  });
  expect(await service.listIssues({ projectId: REPO_PROJECT_ID })).toEqual({
    ok: false, code: "GITHUB_UNAVAILABLE", reason: "not_on_github",
  });
  expect(readJson).not.toHaveBeenCalled();
});

it("makes 3 fixed gh calls with limit 1000 and returns all 130 open issues with truncated=false", async () => {
  const calls: { readonly remote: string; readonly args: readonly string[] }[] = [];
  const service = createIssuesService({
    boardService: { listAgents: () => makeSnapshot() },
    projectResolver: { lookupRemoteRepo: () => Promise.resolve("github.com/acme/widgets") },
    githubCli: {
      readJson: (remote, args) => {
        calls.push({ remote, args });
        if (args[0] === "issue" && args.includes("open")) {
          return Promise.resolve({ ok: true, data: makeRawOpenIssues(130) });
        }
        return Promise.resolve({ ok: true, data: [] });
      },
    },
    now: () => NOW,
  });

  const res = await service.listIssues({ projectId: REPO_PROJECT_ID });
  expect(calls).toHaveLength(3);
  expect(calls.every((c) => c.args.includes(String(ISSUES_LIST_MAX_ITEMS)))).toBe(true);
  expect(res.ok).toBe(true);
  const allIssues = res.ok ? res.output.groups.flatMap((g) => g.issues) : [];
  expect(allIssues).toHaveLength(130);
  expect(res.ok ? res.output.truncated : null).toBe(false);
});

it("sets truncated=true when open issues or open PRs reach the 1000-item cap", async () => {
  const openFullCalls: { readonly remote: string; readonly args: readonly string[] }[] = [];
  const openFullService = createIssuesService({
    boardService: { listAgents: () => makeSnapshot() },
    projectResolver: { lookupRemoteRepo: () => Promise.resolve("github.com/acme/widgets") },
    githubCli: {
      readJson: (remote, args) => {
        openFullCalls.push({ remote, args });
        if (args[0] === "issue" && args.includes("open")) {
          return Promise.resolve({ ok: true, data: makeRawOpenIssues(ISSUES_LIST_MAX_ITEMS) });
        }
        return Promise.resolve({ ok: true, data: [] });
      },
    },
    now: () => NOW,
  });
  const openFullRes = await openFullService.listIssues({ projectId: REPO_PROJECT_ID });
  expect(openFullCalls).toHaveLength(3);
  expect(openFullRes.ok ? openFullRes.output.truncated : false).toBe(true);

  const prFullService = createIssuesService({
    boardService: { listAgents: () => makeSnapshot() },
    projectResolver: { lookupRemoteRepo: () => Promise.resolve("github.com/acme/widgets") },
    githubCli: {
      readJson: (remote, args) => {
        if (remote !== "github.com/acme/widgets") {
          return Promise.resolve({ ok: false, reason: "not_on_github" });
        }
        if (args[0] === "pr") {
          return Promise.resolve({ ok: true, data: makeRawOpenPrs(ISSUES_LIST_MAX_ITEMS) });
        }
        return Promise.resolve({ ok: true, data: [] });
      },
    },
    now: () => NOW,
  });
  const prFullRes = await prFullService.listIssues({ projectId: REPO_PROJECT_ID });
  expect(prFullRes.ok ? prFullRes.output.truncated : false).toBe(true);
});

it("maps gh notFound to ISSUE_NOT_FOUND and propagates gh failure reasons", async () => {
  const service = createIssuesService({
    boardService: { listAgents: () => makeSnapshot() },
    projectResolver: { lookupRemoteRepo: () => Promise.resolve("github.com/acme/widgets") },
    githubCli: {
      readJson: (remote, args) => {
        if (remote !== "github.com/acme/widgets") {
          return Promise.resolve({ ok: false, reason: "not_on_github" });
        }
        if (args[0] === "issue" && args[1] === "view" && args[2] === "9999") {
          return Promise.resolve({ ok: false, reason: "failed", notFound: true });
        }
        if (args[0] === "issue" && args[1] === "view" && args[2] === "500") {
          return Promise.resolve({ ok: false, reason: "timeout" });
        }
        return Promise.resolve({ ok: true, data: [] });
      },
    },
    now: () => NOW,
  });

  expect(await service.getIssue({ projectId: REPO_PROJECT_ID, number: 9999 })).toEqual({
    ok: false, code: "ISSUE_NOT_FOUND", projectId: REPO_PROJECT_ID, number: 9999,
  });
  expect(await service.getIssue({ projectId: REPO_PROJECT_ID, number: 500 })).toEqual({
    ok: false, code: "GITHUB_UNAVAILABLE", reason: "timeout",
  });
});
