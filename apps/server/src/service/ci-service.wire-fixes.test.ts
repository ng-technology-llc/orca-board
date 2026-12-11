// 验收测试：#542（#427-2）第 6、7 条。真的 createCiService 塞假的 ghApi（按路径回造好的 GitHub JSON），不起子进程。
// 造的数据不用真机器名、真仓库名。
import { describe, expect, it } from "vitest";
import { createCiService } from "./ci-service.ts";
import { deepScalars, expectMatchesContract, rec } from "./ci-service-test-helpers.ts";

// ───────── 按约定对齐：只改这一节 ─────────
/** 任务机器种类「未知」在约定里的拼法（#542 第 7 条加的值）。 */
const UNKNOWN_RUNNER_KIND = "unknown";
/** 「工作流名为空」在返回里允许的写法：null、空串或不带这个字段。 */
const isEmptyWorkflowName = (v: unknown): boolean => v === null || v === undefined || v === "";
// ─────────────────────────────────────────

const OWNER = "fixture-user";
const REPO = "app-beta";
const PROJECT_ID = "p-fixture-beta";
const BASE = `repos/${OWNER}/${REPO}`;

function run(id: number, over: Record<string, unknown>): Record<string, unknown> {
  return {
    id,
    head_branch: "main",
    event: "push",
    status: "in_progress",
    conclusion: null,
    run_started_at: "2026-12-11T08:00:00Z",
    created_at: "2026-12-11T08:00:00Z",
    html_url: `https://github.com/${OWNER}/${REPO}/actions/runs/${String(id)}`,
    repository: { full_name: `${OWNER}/${REPO}`, owner: { login: OWNER, type: "User" } },
    ...over,
  };
}

function job(runId: number, id: number, over: Record<string, unknown>): Record<string, unknown> {
  return {
    id,
    name: `job-${String(id)}`,
    status: "in_progress",
    conclusion: null,
    runner_name: null,
    runner_group_name: null,
    labels: [],
    html_url: `https://github.com/${OWNER}/${REPO}/actions/runs/${String(runId)}/job/${String(id)}`,
    ...over,
  };
}

interface FakeWorld {
  readonly runs: readonly Record<string, unknown>[];
  readonly jobs: Readonly<Record<number, readonly Record<string, unknown>[]>>;
  readonly runners: readonly Record<string, unknown>[];
}

function serviceFor(world: FakeWorld): ReturnType<typeof createCiService> {
  return createCiService({
    ghApi: (rawPath: string) => {
      const [path = "", query = ""] = rawPath.replace(/^\/+/u, "").split("?");
      if (path === BASE) return Promise.resolve({ name: REPO, owner: { login: OWNER, type: "User" } });
      if (path === `${BASE}/actions/runs`) {
        const status = new URLSearchParams(query).get("status");
        const runs = world.runs.filter((r) => status === null || r["status"] === status);
        return Promise.resolve({ total_count: runs.length, workflow_runs: runs });
      }
      const jm = /^repos\/[^/]+\/[^/]+\/actions\/runs\/(\d+)\/jobs$/u.exec(path);
      if (jm !== null) {
        const jobs = world.jobs[Number(jm[1])] ?? [];
        return Promise.resolve({ total_count: jobs.length, jobs });
      }
      if (path === `${BASE}/actions/runners`) return Promise.resolve({ total_count: world.runners.length, runners: world.runners });
      return Promise.reject(Object.assign(new Error("gh failed"), { kind: "failed", reason: "failed", code: "failed" }));
    },
    listGithubRepos: () => Promise.resolve([{ projectId: PROJECT_ID, projectName: "Beta", owner: OWNER, repo: REPO }]),
  });
}

function onlyProject(output: unknown): Record<string, unknown> {
  const projects = rec(output)["projects"];
  if (!Array.isArray(projects) || projects.length !== 1) throw new Error("expected exactly one project");
  return rec(projects[0]);
}
const listAt = (p: Record<string, unknown>, key: string): unknown[] => {
  const v = p[key];
  return Array.isArray(v) ? v : [];
};

describe("#542 第 6 条 工作流名缺失", () => {
  it("#542 第 6 条 GitHub 没给工作流名时返回里该字段为空，不出现英文兜底词", async () => {
    const service = serviceFor({
      runs: [
        run(11, { status: "queued", name: null }),
        run(12, { status: "in_progress", name: null }),
        run(13, { status: "completed", conclusion: "success", name: null }),
      ],
      jobs: {},
      runners: [],
    });
    const output = await service.list({});
    await expectMatchesContract(output);
    const p = onlyProject(output);
    const runs = [...listAt(p, "queued"), ...listAt(p, "inProgress"), ...listAt(p, "completed")];
    expect(runs).toHaveLength(3);
    for (const r of runs) expect(isEmptyWorkflowName(rec(r)["workflowName"]), JSON.stringify(r)).toBe(true);
    expect(deepScalars(output)).not.toContain("workflow");
  });
});

describe("#542 第 7 条 未知种类", () => {
  it("#542 第 7 条 任务有机器名、不在机器列表、组名为空、没有 self-hosted 标签时，种类是「未知」", async () => {
    const service = serviceFor({
      runs: [run(21, { status: "in_progress", name: "build" })],
      jobs: {
        21: [
          job(21, 301, { runner_name: "fixture-mystery-01", runner_group_name: "", labels: ["linux", "x64"] }),
          job(21, 302, { runner_name: "fixture-mystery-02", runner_group_name: null, labels: [] }),
        ],
      },
      runners: [{ id: 1, name: "fixture-box-01", os: "Linux", status: "online", busy: false, labels: [{ id: 1, name: "self-hosted", type: "read-only" }] }],
    });
    const output = await service.list({});
    await expectMatchesContract(output);
    const p = onlyProject(output);
    const jobs = listAt(p, "inProgress").flatMap((r) => listAt(rec(r), "jobs"));
    expect(jobs.map((j) => [rec(j)["runnerName"], rec(j)["runnerKind"]])).toEqual([
      ["fixture-mystery-01", UNKNOWN_RUNNER_KIND],
      ["fixture-mystery-02", UNKNOWN_RUNNER_KIND],
    ]);
  });
});
