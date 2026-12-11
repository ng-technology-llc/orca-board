import type { ListAgentsOutput, ProjectId } from "@orca-board/contract";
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

it("makes exactly 3 fixed gh readJson calls for listIssues and groups results", async () => {
  const calls: { readonly remote: string; readonly args: readonly string[] }[] = [];
  const service = createIssuesService({
    boardService: { listAgents: () => makeSnapshot() },
    projectResolver: { lookupRemoteRepo: () => Promise.resolve("github.com/acme/widgets") },
    githubCli: {
      readJson: (remote, args) => {
        calls.push({ remote, args });
        if (args[0] === "issue" && args.includes("open")) {
          return Promise.resolve({
            ok: true,
            data: [{
              number: 4, title: "Waiting issue", url: "https://github.com/acme/widgets/issues/4",
              state: "OPEN", labels: [], updatedAt: "2026-12-11T10:00:00Z", closedAt: null,
            }],
          });
        }
        if (args[0] === "issue" && args.includes("closed")) {
          return Promise.resolve({ ok: true, data: [] });
        }
        return Promise.resolve({
          ok: true,
          data: [{
            number: 104, url: "https://github.com/acme/widgets/pull/104", isDraft: false,
            closingIssuesReferences: [{ number: 4, repository: { name: "widgets", owner: { login: "acme" } } }],
          }],
        });
      },
    },
    now: () => NOW,
  });

  const res = await service.listIssues({ projectId: REPO_PROJECT_ID });
  expect(calls).toHaveLength(3);
  expect(calls.every((c) => c.remote === "github.com/acme/widgets")).toBe(true);
  expect(res.ok).toBe(true);
  const waitingIssues = res.ok ? (res.output.groups[0]?.issues ?? []) : [];
  expect(waitingIssues.map((i) => i.number)).toEqual([4]);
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
