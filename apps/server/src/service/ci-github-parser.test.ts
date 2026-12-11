import { expect, it } from "vitest";
import {
  classifyJobRunner,
  extractGhApiErrorKind,
  mapCompletedRun,
  mapGhConclusion,
} from "./ci-github-parser.ts";
import { CI_MAX_CONCURRENT_GH_REQUESTS, createCiService } from "./ci-service.ts";

function fakeEdgeGhApi(calls: string[]): (rawPath: string) => Promise<unknown> {
  return (rawPath) => {
    calls.push(rawPath);
    const [pathname = "", query = ""] = rawPath.split("?");
    if (pathname === "repos/example-org/empty-repo/actions/runs") {
      return Promise.resolve({ total_count: 0, workflow_runs: [] });
    }
    if (pathname === "repos/example-org/empty-repo") {
      return Promise.resolve({ owner: { login: "example-org", type: "Organization" } });
    }
    if (pathname === "orgs/example-org/actions/runners") {
      return Promise.resolve({
        total_count: 1,
        runners: [
          {
            id: 1,
            name: "org-box-1",
            status: "online",
            busy: false,
            labels: [{ id: 1, name: "self-hosted", type: "read-only" }],
          },
        ],
      });
    }
    if (pathname === "repos/example-org/active-repo/actions/runs") {
      const status = new URLSearchParams(query).get("status");
      if (status === "queued") {
        return Promise.resolve({
          total_count: 1,
          workflow_runs: [
            {
              id: 701,
              name: "lint",
              head_branch: null,
              event: "push",
              status: "queued",
              conclusion: null,
              run_started_at: null,
              created_at: "2026-12-10T10:00:00Z",
              html_url: "https://github.com/example-org/active-repo/actions/runs/701",
              repository: { owner: { login: "example-org", type: "Organization" } },
            },
          ],
        });
      }
      return Promise.resolve({ total_count: 0, workflow_runs: [] });
    }
    if (pathname === "repos/example-org/active-repo/actions/runs/701/jobs") {
      return Promise.reject(Object.assign(new Error("timeout"), { kind: "timeout" }));
    }
    return Promise.reject(Object.assign(new Error("failed"), { kind: "failed" }));
  };
}

it("extracts GhApiErrorKind from kind, reason, or code and falls back to failed", () => {
  expect(extractGhApiErrorKind({ kind: "gh_not_found" })).toBe("gh_not_found");
  expect(extractGhApiErrorKind({ reason: "not_logged_in" })).toBe("not_logged_in");
  expect(extractGhApiErrorKind({ code: "not_on_github" })).toBe("not_on_github");
  expect(extractGhApiErrorKind(new Error("boom"))).toBe("failed");
  expect(extractGhApiErrorKind(null)).toBe("failed");
});

it("maps GitHub workflow conclusions into success, failure, cancelled, or other", () => {
  expect(mapGhConclusion("success")).toBe("success");
  expect(mapGhConclusion("failure")).toBe("failure");
  expect(mapGhConclusion("timed_out")).toBe("failure");
  expect(mapGhConclusion("startup_failure")).toBe("failure");
  expect(mapGhConclusion("cancelled")).toBe("cancelled");
  expect(mapGhConclusion("skipped")).toBe("other");
  expect(mapGhConclusion("neutral")).toBe("other");
  expect(mapGhConclusion(null)).toBe("other");
});

it("classifies job runners across self-hosted list, group name, labels, and unassigned", () => {
  const base = {
    id: 1,
    name: "build",
    status: "in_progress",
    html_url: "https://github.com/example-org/demo/actions/runs/1/job/1",
  };
  expect(
    classifyJobRunner({ ...base, runner_name: "   ", runner_group_name: "Default" }, new Set()),
  ).toEqual({ runnerKind: "unassigned", runnerName: null });
  expect(
    classifyJobRunner(
      { ...base, runner_name: "custom-box", runner_group_name: "GitHub Actions" },
      new Set(["custom-box"]),
    ),
  ).toEqual({ runnerKind: "self_hosted", runnerName: "custom-box" });
  expect(
    classifyJobRunner(
      { ...base, runner_name: "GitHub Actions 2", runner_group_name: null, labels: ["ubuntu-latest"] },
      new Set(),
    ),
  ).toEqual({ runnerKind: "github_hosted", runnerName: "GitHub Actions 2" });
  expect(
    classifyJobRunner(
      { ...base, runner_name: "my-box", runner_group_name: null, labels: ["self-hosted"] },
      new Set(),
    ),
  ).toEqual({ runnerKind: "self_hosted", runnerName: "my-box" });
  expect(
    classifyJobRunner(
      { ...base, runner_name: "mystery-box", runner_group_name: null, labels: ["linux"] },
      new Set(),
    ),
  ).toEqual({ runnerKind: "unknown", runnerName: "mystery-box" });
});

it("falls back workflowName from name to display_title and finally null without hardcoded English", () => {
  const baseRun = {
    id: 1,
    head_branch: "main",
    event: "push",
    status: "completed",
    conclusion: "success",
    run_started_at: "2026-12-10T10:00:00Z",
    created_at: "2026-12-10T10:00:00Z",
    html_url: "https://github.com/example-org/demo/actions/runs/1",
  };
  expect(mapCompletedRun({ ...baseRun, name: "ci", display_title: "feat: x" }).workflowName).toBe("ci");
  expect(mapCompletedRun({ ...baseRun, name: null, display_title: "feat: x" }).workflowName).toBe("feat: x");
  expect(mapCompletedRun({ ...baseRun, name: "   ", display_title: "" }).workflowName).toBeNull();
  expect(mapCompletedRun({ ...baseRun, name: null, display_title: null }).workflowName).toBeNull();
});

it("falls back to repos/{owner}/{repo} for owner type when a repo has no runs and isolates per-run job errors", async () => {
  const calls: string[] = [];
  const service = createCiService({
    ghApi: fakeEdgeGhApi(calls),
    listGithubRepos: () =>
      Promise.resolve([
        { projectId: "p-empty", projectName: "Empty", owner: "example-org", repo: "empty-repo" },
        { projectId: "p-active", projectName: "Active", owner: "example-org", repo: "active-repo" },
      ]),
  });

  const out = await service.list({});
  expect(out.projects).toHaveLength(2);
  const emptyProj = out.projects[0];
  const activeProj = out.projects[1];
  expect(emptyProj?.runners).toEqual({
    status: "available",
    items: [{ name: "org-box-1", online: true, busy: false, labels: ["self-hosted"] }],
  });
  expect(activeProj?.queued[0]?.jobsError).toBe("timeout");
  expect(activeProj?.queued[0]?.branch).toBe("");
  expect(activeProj?.queued[0]?.startedAt).toBe("2026-12-10T10:00:00Z");
  expect(calls.filter((p) => p === "orgs/example-org/actions/runners?per_page=100")).toHaveLength(1);
  expect(calls).toContain("repos/example-org/empty-repo");
  expect(CI_MAX_CONCURRENT_GH_REQUESTS).toBe(4);
});
