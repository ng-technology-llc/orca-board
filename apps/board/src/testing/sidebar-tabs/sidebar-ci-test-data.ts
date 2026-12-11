// #546 验收测试的造数据：`ci.list`（GET /api/ci，可带 ?projectId=）回的假数据和假接口。
//   甲 alpha-remote：排队中 1 个、正在跑 1 个（三个任务：自托管、GitHub 的机器、还没分到）、跑完 3 个（过 / 没过 / 取消，
//       工作流名、分支、开始时间都一样，只有结论不同）；自托管机器 3 台：一在线忙、二在线闲、三离线闲。
//   乙 beta-remote：正在跑 1 个（自托管）、跑完 1 个（过）；自托管机器读不到（no_access）。
// 所有运行都在「现在」（NOW_ISO）之前 7 分钟开始。仓库名、机器名都是假的。
import { ALPHA, ALPHA_ID, BETA, BETA_ID, GAMMA, OTHER_NAME } from "./sidebar-issues-test-fixture.tsx";

// ---- #542 合入后会变的两样拼法，只在这里改 ----
/** #542 加的「未知」机器种类。 */
const UNKNOWN_RUNNER_KIND = "unknown";
/** #542 起工作流名可为空时的拼法。 */
const EMPTY_WORKFLOW_NAME = null;

export const NOW_ISO = "2026-12-07T10:10:00.000Z";
const STARTED_AT = "2026-12-07T10:03:00.000Z";
/** 所有运行都在 7 分钟前开始；运行号、任务号里都不含数字 7。 */
export const STARTED_MINUTES = 7;

const OWNER = "example-org";

interface FakeJob {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly runnerKind: string;
  readonly runnerName: string | null;
  readonly htmlUrl: string;
}

interface FakeRunBase {
  readonly id: number;
  readonly workflowName: string | null;
  readonly branch: string;
  readonly event: string;
  readonly startedAt: string;
  readonly htmlUrl: string;
}

interface FakeActiveRun extends FakeRunBase {
  readonly jobs: readonly FakeJob[];
  readonly jobsError: string | null;
}

interface FakeCompletedRun extends FakeRunBase {
  readonly conclusion: string;
}

interface FakeRunner {
  readonly name: string;
  readonly online: boolean;
  readonly busy: boolean;
  readonly labels: readonly string[];
}

type FakeRunners =
  | { readonly status: "available"; readonly items: readonly FakeRunner[] }
  | { readonly status: "unavailable"; readonly reason: string };

export interface FakeCiProject {
  readonly projectId: string;
  readonly projectName: string;
  readonly owner: string;
  readonly repo: string;
  readonly queued: readonly FakeActiveRun[];
  readonly inProgress: readonly FakeActiveRun[];
  readonly completed: readonly FakeCompletedRun[];
  readonly runners: FakeRunners;
  readonly error: string | null;
}

function runUrl(repo: string, id: number): string {
  return `https://github.com/${OWNER}/${repo}/actions/runs/${String(id)}`;
}

function job(repo: string, runId: number, id: number, name: string, runnerKind: string, runnerName: string | null): FakeJob {
  return { id, name, status: runnerKind === "unassigned" ? "queued" : "in_progress", runnerKind, runnerName, htmlUrl: `${runUrl(repo, runId)}/job/${String(id)}` };
}

function activeRun(repo: string, id: number, workflowName: string | null, branch: string, jobs: readonly FakeJob[]): FakeActiveRun {
  return { id, workflowName, branch, event: "push", startedAt: STARTED_AT, htmlUrl: runUrl(repo, id), jobs, jobsError: null };
}

function completedRun(repo: string, id: number, workflowName: string, branch: string, conclusion: string): FakeCompletedRun {
  return { id, workflowName, branch, event: "push", startedAt: STARTED_AT, htmlUrl: runUrl(repo, id), conclusion };
}

function runner(name: string, online: boolean, busy: boolean): FakeRunner {
  return { name, online, busy, labels: ["self-hosted"] };
}

export const ALPHA_RUNS = {
  queued: runUrl(ALPHA, 1101),
  running: runUrl(ALPHA, 1102),
  success: runUrl(ALPHA, 1103),
  failure: runUrl(ALPHA, 1104),
  cancelled: runUrl(ALPHA, 1105),
} as const;
export const BETA_RUNS = { running: runUrl(BETA, 1201), done: runUrl(BETA, 1202) } as const;
/** 刷新后才出现的运行。 */
export const ALPHA_REFRESHED_RUN = runUrl(ALPHA, 1106);

export const ALPHA_WORKFLOWS = { queued: "wf-queued-alpha", running: "wf-running-alpha", done: "wf-done-alpha" } as const;
export const ALPHA_BRANCHES = { queued: "br-queued-alpha", running: "br-running-alpha", done: "br-done-alpha" } as const;

export const JOBS = {
  selfHosted: { name: "job-self", runner: "fake-runner-job-a" },
  githubHosted: { name: "job-github", runner: "fake-gh-machine-b" },
  unassigned: { name: "job-waiting", runner: null },
  unknown: { name: "job-unknown", runner: "fake-runner-mystery-c" },
} as const;

export const ALPHA_RUNNERS = {
  onlineBusy: "fake-runner-one",
  onlineIdle: "fake-runner-two",
  offlineIdle: "fake-runner-three",
} as const;
const BETA_JOB_RUNNER = "fake-runner-beta-job";

function alphaProject(): FakeCiProject {
  return {
    projectId: ALPHA_ID, projectName: ALPHA, owner: OWNER, repo: ALPHA,
    queued: [activeRun(ALPHA, 1101, ALPHA_WORKFLOWS.queued, ALPHA_BRANCHES.queued, [job(ALPHA, 1101, 2101, "job-queued", "unassigned", null)])],
    inProgress: [activeRun(ALPHA, 1102, ALPHA_WORKFLOWS.running, ALPHA_BRANCHES.running, [
      job(ALPHA, 1102, 2201, JOBS.selfHosted.name, "self_hosted", JOBS.selfHosted.runner),
      job(ALPHA, 1102, 2202, JOBS.githubHosted.name, "github_hosted", JOBS.githubHosted.runner),
      job(ALPHA, 1102, 2203, JOBS.unassigned.name, "unassigned", JOBS.unassigned.runner),
    ])],
    completed: [
      completedRun(ALPHA, 1103, ALPHA_WORKFLOWS.done, ALPHA_BRANCHES.done, "success"),
      completedRun(ALPHA, 1104, ALPHA_WORKFLOWS.done, ALPHA_BRANCHES.done, "failure"),
      completedRun(ALPHA, 1105, ALPHA_WORKFLOWS.done, ALPHA_BRANCHES.done, "cancelled"),
    ],
    runners: { status: "available", items: [
      runner(ALPHA_RUNNERS.onlineBusy, true, true),
      runner(ALPHA_RUNNERS.onlineIdle, true, false),
      runner(ALPHA_RUNNERS.offlineIdle, false, false),
    ] },
    error: null,
  };
}

function betaProject(): FakeCiProject {
  return {
    projectId: BETA_ID, projectName: BETA, owner: OWNER, repo: BETA,
    queued: [],
    inProgress: [activeRun(BETA, 1201, "wf-running-beta", "br-running-beta", [job(BETA, 1201, 2301, "job-beta", "self_hosted", BETA_JOB_RUNNER)])],
    completed: [completedRun(BETA, 1202, "wf-done-beta", "br-done-beta", "success")],
    runners: { status: "unavailable", reason: "no_access" },
    error: null,
  };
}

/** 主数据：甲、乙两个项目（都只用主干上已有的拼法）。 */
export function makeCiProjects(): FakeCiProject[] {
  return [alphaProject(), betaProject()];
}

/** 第 4 条用：甲正在跑的那次再加一个「未知」机器上的任务。 */
export function makeCiProjectsWithUnknownJob(): FakeCiProject[] {
  const alpha = alphaProject();
  const running = alpha.inProgress[0];
  if (running === undefined) throw new Error("fixture: alpha has no running run");
  const withUnknown = { ...running, jobs: [...running.jobs, job(ALPHA, 1102, 2204, JOBS.unknown.name, UNKNOWN_RUNNER_KIND, JOBS.unknown.runner)] };
  return [{ ...alpha, inProgress: [withUnknown] }, betaProject()];
}

/** 第 11 条用：甲排队中两次运行，分支、开始时间相同，一个有工作流名、一个为空。 */
export const NAMED_QUEUED = { url: runUrl(ALPHA, 1301), workflow: "wf-named-alpha" } as const;
export const UNNAMED_QUEUED = runUrl(ALPHA, 1302);
export function makeCiProjectsWithEmptyWorkflowName(): FakeCiProject[] {
  const alpha = alphaProject();
  return [{
    ...alpha,
    queued: [
      activeRun(ALPHA, 1301, NAMED_QUEUED.workflow, "br-same-alpha", []),
      activeRun(ALPHA, 1302, EMPTY_WORKFLOW_NAME, "br-same-alpha", []),
    ],
  }, betaProject()];
}

/** 第 8 条用：甲读的时候超时（timeout），乙照常。 */
export function makeCiProjectsAlphaTimeout(): FakeCiProject[] {
  const alpha = alphaProject();
  return [{ ...alpha, queued: [], inProgress: [], completed: [], runners: { status: "available", items: [] }, error: "timeout" }, betaProject()];
}

/** 第 9 条用：有项目但三组都空。 */
export function makeEmptyCiProjects(): FakeCiProject[] {
  return [alphaProject(), betaProject()].map((p) => ({ ...p, queued: [], inProgress: [], completed: [], runners: { status: "available", items: [] } }));
}

/** 第 10 条用：刷新后甲多一次跑完的运行。 */
export function makeCiProjectsAfterRefresh(): FakeCiProject[] {
  const alpha = alphaProject();
  return [{ ...alpha, completed: [...alpha.completed, completedRun(ALPHA, 1106, "wf-refreshed-alpha", "br-refreshed-alpha", "success")] }, betaProject()];
}

function runTexts(run: FakeActiveRun | FakeCompletedRun): string[] {
  const jobs = "jobs" in run ? run.jobs.flatMap((j) => (j.runnerName === null ? [j.name] : [j.name, j.runnerName])) : [];
  return [...(run.workflowName === null ? [] : [run.workflowName]), run.branch, ...jobs];
}

function projectTexts(p: FakeCiProject): string[] {
  const runners = p.runners.status === "available" ? p.runners.items.map((r) => r.name) : [];
  const runs = [...p.queued, ...p.inProgress, ...p.completed].flatMap(runTexts);
  return [p.projectName, p.repo, `${p.owner}/${p.repo}`, ...runs, ...runners];
}

/** 页上会出现的造数据（项目名、仓库名、工作流名、分支、任务名、机器名），读固定文字时去掉。 */
export function dataTextsOf(projects: readonly FakeCiProject[]): string[] {
  const texts = new Set<string>([ALPHA, BETA, GAMMA, OTHER_NAME, OWNER, ...projects.flatMap(projectTexts)]);
  return [...texts].sort((a, b) => b.length - a.length);
}

// ---- 假的 ci.list ----

export interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

export function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

export class FakeCiApi {
  /** 每次请求带的 projectId（没带为 null）。 */
  readonly calls: (string | null)[] = [];
  /** 第 n 次（从 1 起）请求回什么；默认一直回构造时给的数据。 */
  reply: (call: number) => readonly FakeCiProject[] | Promise<readonly FakeCiProject[]>;

  constructor(projects: readonly FakeCiProject[]) {
    this.reply = () => projects;
  }

  async handle(url: URL): Promise<Response> {
    const projectId = url.searchParams.get("projectId");
    this.calls.push(projectId);
    const all = await this.reply(this.calls.length);
    const projects = projectId === null ? all : all.filter((p) => p.projectId === projectId);
    return new Response(JSON.stringify({ projects }), { status: 200, headers: { "content-type": "application/json" } });
  }
}

