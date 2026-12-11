// 验收测试 #530 共用的小工具：假 GitHub（按路径返回造好的 GitHub REST JSON）、取值函数、约定校验。
// 造的数据照 GitHub REST 文档的真实字段；机器名、仓库名、组织名都是编的。
import * as contractModule from "@orca-board/contract";
import { expect } from "vitest";
import { createCiService } from "./ci-service.ts";

// ───────────────────────── 按约定对齐：只改这一节 ─────────────────────────
// 小单没写死返回字段名，下面的取值函数按常见拼法先写；约定定下来后字段名不同，只改这一节。

/** 出错种类（负责人 12-11 留言定的那组名字）。 */
type GhErrorKind = "gh_not_found" | "not_logged_in" | "no_access" | "not_on_github" | "timeout" | "failed";

/** 假 ghApi 抛的「带种类的错」。 */
function ghError(kind: GhErrorKind): Error {
  return Object.assign(new Error(`gh ${kind}`), { kind, reason: kind, code: kind });
}

/** list() 的返回值：若包成 { ok, output } 就拆开。 */
export function listOutput(result: unknown): unknown {
  const r = rec(result);
  if (r["ok"] === true && "output" in r) return r["output"];
  return result;
}

/** 返回里的项目列表、按 projectId 找项目。 */
export const projectsOf = (output: unknown): readonly unknown[] => firstArray(rec(output), ["projects", "items"]);
export function projectById(output: unknown, projectId: string): unknown {
  const hit = projectsOf(output).find((p) => rec(p)["projectId"] === projectId || rec(p)["id"] === projectId);
  if (hit === undefined) throw new Error(`project ${projectId} missing from output`);
  return hit;
}

/** 三类运行。 */
export const queuedRuns = (p: unknown): readonly unknown[] => firstArray(rec(p), ["queued", "queuedRuns"]);
export const runningRuns = (p: unknown): readonly unknown[] =>
  firstArray(rec(p), ["inProgress", "running", "inProgressRuns", "runningRuns"]);
export const completedRuns = (p: unknown): readonly unknown[] =>
  firstArray(rec(p), ["completed", "recentCompleted", "recent", "completedRuns", "recentRuns"]);

/** 跑完的运行的结论值（过 / 没过 / 取消 / 其他）。 */
export const runConclusion = (run: unknown): unknown => firstDefined(rec(run), ["conclusion", "result", "outcome"]);

/** 正在跑的运行里的任务。 */
export const runJobs = (run: unknown): readonly unknown[] => firstArray(rec(run), ["jobs"]);

/** 任务所在机器：种类 + 机器名。 */
export function jobRunner(job: unknown): { kind: unknown; name: unknown } {
  const j = rec(job);
  const nested = rec(j["runner"] ?? j["machine"]);
  return {
    kind: firstDefined(j, ["runnerKind", "runnerType", "machineKind"]) ?? firstDefined(nested, ["kind", "type"]),
    name: firstDefined(j, ["runnerName", "machineName"]) ?? firstDefined(nested, ["name"]),
  };
}
export const isSelfHostedKind = (k: unknown): boolean => typeof k === "string" && /self/iu.test(k);
export const isGithubKind = (k: unknown): boolean =>
  typeof k === "string" && /github|hosted/iu.test(k) && !/self/iu.test(k);
export const isUnassignedKind = (k: unknown): boolean =>
  typeof k === "string" && /unassigned|not_?assigned|pending|none|waiting/iu.test(k);

/** 项目的自托管机器部分（读得到时的列表 / 读不到时的原因）。 */
export function runnersPart(p: unknown): unknown {
  const r = rec(p);
  return r["runners"] ?? r["selfHostedRunners"] ?? r["machines"];
}
export function runnerList(p: unknown): readonly unknown[] | null {
  const part = runnersPart(p);
  if (isArray(part)) return part;
  const r = rec(part);
  for (const key of ["runners", "items", "machines", "list"]) {
    const v = r[key];
    if (isArray(v)) return v;
  }
  return null;
}
export const runnerOnline = (runner: unknown): boolean => {
  const r = rec(runner);
  return r["online"] === true || r["status"] === "online";
};
export const runnerBusy = (runner: unknown): boolean => rec(runner)["busy"] === true;

/** 不认识的 projectId：约定里的错。按「抛错，或返回值里带 not found / unknown 之类标记且没有项目」判。 */
export async function expectUnknownProjectError(call: () => Promise<unknown>): Promise<void> {
  const outcome = await call().then(
    (value: unknown) => ({ thrown: false, value }),
    (err: unknown) => ({ thrown: true, value: err }),
  );
  if (outcome.thrown) return;
  expect(JSON.stringify(outcome.value)).toMatch(/not_?found|unknown|PROJECT/iu);
  expect(projectsOf(listOutput(outcome.value)).length).toBe(0);
}
// ─────────────────────────────────────────────────────────────────────────────

// ───────── 通用小工具 ─────────
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isArray(v: unknown): v is readonly unknown[] {
  return Array.isArray(v);
}
export function rec(v: unknown): Record<string, unknown> {
  return isRecord(v) ? v : {};
}
function firstArray(r: Record<string, unknown>, keys: readonly string[]): readonly unknown[] {
  for (const key of keys) {
    const v = r[key];
    if (isArray(v)) return v;
  }
  throw new Error(`no array field (tried ${keys.join(", ")}): ${JSON.stringify(Object.keys(r))}`);
}
function firstDefined(r: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    if (r[key] !== undefined && r[key] !== null) return r[key];
  }
  return undefined;
}
/** 把一个值里所有的标量（深度遍历）收出来，用于按语义断言「带了这个值」。 */
export function deepScalars(v: unknown, out: unknown[] = []): unknown[] {
  if (isArray(v)) {
    for (const item of v) deepScalars(item, out);
  } else if (isRecord(v)) {
    for (const item of Object.values(v)) deepScalars(item, out);
  } else {
    out.push(v);
  }
  return out;
}
export const containsValue = (v: unknown, expected: unknown): boolean => deepScalars(v).includes(expected);
export function findByValue(items: readonly unknown[], expected: unknown): unknown {
  const hit = items.find((item) => containsValue(item, expected));
  if (hit === undefined) throw new Error(`no item containing ${String(expected)}`);
  return hit;
}

// ───────── 约定校验：用约定导出的 ci.list 输出 schema ─────────
export function findCiListProcedure(): Record<string, unknown> {
  for (const value of Object.values(contractModule)) {
    const ci = rec(rec(value)["ci"]);
    if (isRecord(ci["list"]) && "~orpc" in ci["list"]) return ci["list"];
  }
  for (const [name, value] of Object.entries(contractModule)) {
    if (/ci/iu.test(name) && /list/iu.test(name) && isRecord(value) && "~orpc" in value) return value;
  }
  throw new Error("ci.list procedure not found in @orca-board/contract");
}
const isValidateFn = (v: unknown): v is (value: unknown) => unknown => typeof v === "function";
export async function expectMatchesContract(output: unknown): Promise<void> {
  const schema = rec(rec(findCiListProcedure()["~orpc"])["outputSchema"]);
  const validate = rec(schema["~standard"])["validate"];
  if (!isValidateFn(validate)) throw new Error("ci.list has no output schema");
  const result: unknown = await Promise.resolve(validate(output));
  expect(rec(result)["issues"]).toBeUndefined();
}

// ───────── 假 GitHub ─────────
export interface GhRun {
  id: number;
  name: string;
  head_branch: string;
  event: string;
  status: "queued" | "in_progress" | "completed";
  conclusion: string | null;
  run_started_at: string;
  created_at: string;
  html_url: string;
  repository: { full_name: string; owner: { login: string; type: string } };
}
export interface GhJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  runner_name: string | null;
  runner_group_name: string | null;
  labels: string[];
  html_url: string;
}
export interface GhRunner {
  id: number;
  name: string;
  os: string;
  status: "online" | "offline";
  busy: boolean;
  labels: { id: number; name: string; type: string }[];
}
export interface RepoRef {
  readonly owner: string;
  readonly repo: string;
  readonly ownerType: "Organization" | "User";
}
export interface FakeRepo extends RepoRef {
  readonly projectId: string;
  readonly projectName: string;
  readonly runs: readonly GhRun[];
  readonly jobs?: Readonly<Record<number, readonly GhJob[]>>;
  readonly repoRunners?: readonly GhRunner[];
  readonly runsError?: GhErrorKind;
}
export type OrgRunners = Readonly<Record<string, readonly GhRunner[] | GhErrorKind>>;

let nextId = 1000;
export function ghRun(repo: RepoRef, over: Partial<GhRun> & Pick<GhRun, "status">): GhRun {
  const id = nextId++;
  const started = over.run_started_at ?? "2026-12-10T08:00:00Z";
  return {
    id,
    name: "build",
    head_branch: "main",
    event: "push",
    conclusion: null,
    run_started_at: started,
    created_at: started,
    html_url: `https://github.com/${repo.owner}/${repo.repo}/actions/runs/${String(id)}`,
    repository: { full_name: `${repo.owner}/${repo.repo}`, owner: { login: repo.owner, type: repo.ownerType } },
    ...over,
  };
}
export function ghJob(over: Partial<GhJob> & Pick<GhJob, "name">): GhJob {
  const id = nextId++;
  return {
    id,
    status: "in_progress",
    conclusion: null,
    runner_name: null,
    runner_group_name: null,
    labels: ["self-hosted"],
    html_url: `https://github.com/example-org/example-repo/actions/runs/1/job/${String(id)}`,
    ...over,
  };
}
export function ghRunner(name: string, status: "online" | "offline", busy: boolean, labels: readonly string[]): GhRunner {
  return {
    id: nextId++,
    name,
    os: "Linux",
    status,
    busy,
    labels: labels.map((label, i) => ({ id: i + 1, name: label, type: "read-only" })),
  };
}

function orgRunnersResponse(orgRunners: OrgRunners, org: string): unknown {
  const runners = orgRunners[org];
  if (runners === undefined) throw ghError("no_access");
  if (typeof runners === "string") throw ghError(runners);
  return { total_count: runners.length, runners };
}

function repoResponse(repo: FakeRepo, rest: string, params: URLSearchParams): unknown {
  if (rest === "") {
    return { name: repo.repo, full_name: `${repo.owner}/${repo.repo}`, owner: { login: repo.owner, type: repo.ownerType } };
  }
  if (rest === "/actions/runs") {
    if (repo.runsError !== undefined) throw ghError(repo.runsError);
    const status = params.get("status");
    const runs = status === null ? repo.runs : repo.runs.filter((r) => r.status === status);
    return { total_count: runs.length, workflow_runs: runs };
  }
  const jobsMatch = /^\/actions\/runs\/(\d+)\/jobs$/u.exec(rest);
  if (jobsMatch !== null) {
    const jobs = repo.jobs?.[Number(jobsMatch[1])] ?? [];
    return { total_count: jobs.length, jobs };
  }
  if (rest === "/actions/runners") {
    if (repo.repoRunners === undefined) throw ghError("no_access");
    return { total_count: repo.repoRunners.length, runners: repo.repoRunners };
  }
  throw ghError("failed");
}

/** 去掉开头的 / 和查询串，只剩路径。 */
export const stripPath = (p: string): string => p.replace(/^\/+/u, "").split("?")[0] ?? "";

export function fakeGithub(
  repos: readonly FakeRepo[],
  orgRunners: OrgRunners = {},
): { service: ReturnType<typeof createCiService>; calls: string[] } {
  const calls: string[] = [];
  function route(rawPath: string): unknown {
    const [pathname = "", query = ""] = rawPath.replace(/^\/+/u, "").split("?");
    const orgMatch = /^orgs\/([^/]+)\/actions\/runners$/u.exec(pathname);
    if (orgMatch !== null) return orgRunnersResponse(orgRunners, orgMatch[1] ?? "");
    const repoMatch = /^repos\/([^/]+)\/([^/]+)(\/.*)?$/u.exec(pathname);
    const repo = repos.find((r) => r.owner === repoMatch?.[1] && r.repo === repoMatch[2]);
    if (repoMatch === null || repo === undefined) throw ghError("no_access");
    return repoResponse(repo, repoMatch[3] ?? "", new URLSearchParams(query));
  }
  async function ghApi(rawPath: string): Promise<unknown> {
    calls.push(rawPath);
    await Promise.resolve();
    return route(rawPath);
  }
  const service = createCiService({
    ghApi,
    listGithubRepos: () =>
      Promise.resolve(repos.map(({ projectId, projectName, owner, repo }) => ({ projectId, projectName, owner, repo }))),
  });
  return { service, calls };
}

export const ORG = "example-org";
export const orgRepo = (repo: string): RepoRef => ({ owner: ORG, repo, ownerType: "Organization" });
