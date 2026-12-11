import {
  deriveLocalProjectId,
  deriveRemoteProjectId,
  type ProjectGroup,
  type ProjectId,
} from "@orca-board/contract";
import { expect, it } from "vitest";
import type { GithubCliAdapter } from "../adapters/github-cli.ts";
import type { ProjectResolverPort } from "../adapters/project-resolver.ts";
import type { BoardService } from "./board-service.ts";
import { createWiredCiService } from "./ci-wiring.ts";

function makeStubBoardService(projects: readonly ProjectGroup[]): BoardService {
  const notUsed = (): never => {
    throw new Error("not used in ci-wiring test");
  };
  return {
    start: notUsed,
    stop: notUsed,
    listAgents: () => ({ serverTime: "2026-12-11T08:00:00Z", latestSeq: 1, projects: [...projects] }),
    markAgentRead: notUsed,
    subscribeEvents: notUsed,
    listMachineStates: notUsed,
    pollMachinesOnce: notUsed,
    pruneExpiredCrashesOnce: notUsed,
    getAgentRuntime: notUsed,
    getTerminalRuntime: notUsed,
    notifyConversationUpdated: notUsed,
    onAgentLifecycleChange: notUsed,
    readTerminalScreen: notUsed,
    watchTerminalScreen: notUsed,
  };
}

function makeStubResolver(remotes: ReadonlyMap<ProjectId, string | null>): ProjectResolverPort {
  return {
    resolveProject: () => Promise.reject(new Error("not used")),
    lookupRemoteRepo: (projectId) => Promise.resolve(remotes.get(projectId) ?? null),
    clearCache: () => undefined,
  };
}

function makeOrgRunnerAdapter(
  apiCalls: Array<{ readonly remote: string; readonly path: string }>,
): GithubCliAdapter {
  return {
    readJson: () => Promise.resolve({ ok: false, reason: "failed" }),
    readApi: (remote, path) => {
      apiCalls.push({ remote, path });
      const [barePath = ""] = path.split("?");
      if (barePath === "repos/fixture-org/alpha/actions/runs") {
        return Promise.resolve({ ok: true, data: { total_count: 0, workflow_runs: [] } });
      }
      if (barePath === "repos/fixture-org/alpha") {
        return Promise.resolve({
          ok: true,
          data: { owner: { login: "fixture-org", type: "Organization" } },
        });
      }
      if (barePath === "orgs/fixture-org/actions/runners") {
        return Promise.resolve({
          ok: true,
          data: {
            total_count: 1,
            runners: [{ id: 1, name: "org-box-01", status: "online", busy: false, labels: [] }],
          },
        });
      }
      return Promise.resolve({ ok: false, reason: "no_access" });
    },
    dispose: () => undefined,
  };
}

it("filters to github.com remote_repo projects and routes org runner reads through githubCliAdapter.readApi", async () => {
  const orgRepoId = deriveRemoteProjectId("https://github.com/Fixture-Org/Alpha.git");
  const missingRemoteId = deriveRemoteProjectId("https://github.com/Fixture-Org/Unseen.git");
  const gitlabId = deriveRemoteProjectId("https://gitlab.example.com/group/beta.git");
  if (orgRepoId === null || missingRemoteId === null || gitlabId === null) {
    throw new Error("failed to derive remote project ids");
  }
  const localId = deriveLocalProjectId("m1", "/srv/local-only");
  const projects: ProjectGroup[] = [
    { kind: "remote_repo", id: orgRepoId, machineCode: null, name: "Alpha", agents: [] },
    { kind: "remote_repo", id: missingRemoteId, machineCode: null, name: "Unseen", agents: [] },
    { kind: "remote_repo", id: gitlabId, machineCode: null, name: "Beta", agents: [] },
    { kind: "local", id: localId, machineCode: "m1", name: "LocalOnly", agents: [] },
  ];
  const remotes = new Map<ProjectId, string | null>([
    [orgRepoId, "github.com/Fixture-Org/Alpha"],
    [missingRemoteId, null],
    [gitlabId, "gitlab.example.com/group/beta"],
  ]);
  const apiCalls: Array<{ readonly remote: string; readonly path: string }> = [];
  const service = createWiredCiService({
    boardService: makeStubBoardService(projects),
    projectResolver: makeStubResolver(remotes),
    githubCliAdapter: makeOrgRunnerAdapter(apiCalls),
  });

  const out = await service.list({});
  expect(out.projects).toHaveLength(1);
  expect(out.projects[0]?.projectId).toBe(orgRepoId);
  expect(out.projects[0]?.owner).toBe("fixture-org");
  expect(out.projects[0]?.repo).toBe("alpha");
  expect(out.projects[0]?.runners).toEqual({
    status: "available",
    items: [{ name: "org-box-01", online: true, busy: false, labels: [] }],
  });
  expect(apiCalls).toContainEqual({
    remote: "github.com/fixture-org/alpha",
    path: "orgs/fixture-org/actions/runners?per_page=100",
  });
});

it("propagates shared GithubUnavailableReason when githubCliAdapter.readApi fails", async () => {
  const repoId = deriveRemoteProjectId("https://github.com/fixture-org/gamma.git");
  if (repoId === null) throw new Error("failed to derive remote project id");
  const service = createWiredCiService({
    boardService: makeStubBoardService([
      { kind: "remote_repo", id: repoId, machineCode: null, name: "Gamma", agents: [] },
    ]),
    projectResolver: makeStubResolver(new Map([[repoId, "github.com/fixture-org/gamma"]])),
    githubCliAdapter: {
      readJson: () => Promise.resolve({ ok: false, reason: "failed" }),
      readApi: () => Promise.resolve({ ok: false, reason: "not_logged_in" }),
      dispose: () => undefined,
    },
  });

  const out = await service.list({});
  expect(out.projects[0]?.error).toBe("not_logged_in");
  expect(out.projects[0]?.runners).toEqual({ status: "unavailable", reason: "not_logged_in" });
});
