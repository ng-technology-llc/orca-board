// 验收测试：#530 标准 1–4。只测 createCiService(deps).list(...) 的返回值和假 ghApi 被调的路径。
import { expect, it } from "vitest";
import {
  ORG,
  completedRuns,
  containsValue,
  deepScalars,
  expectMatchesContract,
  fakeGithub,
  findByValue,
  ghJob,
  ghRun,
  ghRunner,
  isGithubKind,
  isSelfHostedKind,
  isUnassignedKind,
  jobRunner,
  listOutput,
  orgRepo,
  projectById,
  queuedRuns,
  runConclusion,
  runJobs,
  runnerBusy,
  runnerList,
  runnerOnline,
  runningRuns,
  stripPath,
  type RepoRef,
} from "./ci-service-test-helpers.ts";

it("标准 1：三种运行分开，带工作流名、分支、开始时间、原样 html_url；跑完的「过」「没过」「取消」分得开", async () => {
  const base = orgRepo("alpha-repo");
  const queued = ghRun(base, { status: "queued", name: "lint", head_branch: "feature/queued-x", event: "pull_request", run_started_at: "2026-12-10T09:00:00Z" });
  const running = ghRun(base, { status: "in_progress", name: "deploy", head_branch: "release/r1", event: "workflow_dispatch", run_started_at: "2026-12-10T09:05:00Z" });
  const passed = ghRun(base, { status: "completed", conclusion: "success", name: "ci-pass", head_branch: "main", run_started_at: "2026-12-10T07:00:00Z" });
  const failed = ghRun(base, { status: "completed", conclusion: "failure", name: "ci-fail", head_branch: "fix/a", run_started_at: "2026-12-10T06:00:00Z" });
  const cancelled = ghRun(base, { status: "completed", conclusion: "cancelled", name: "ci-cancel", head_branch: "fix/b", run_started_at: "2026-12-10T05:00:00Z" });
  const jobs = { [running.id]: [ghJob({ name: "deploy-job", runner_name: "GitHub Actions 3", runner_group_name: "GitHub Actions" })] };
  const { service } = fakeGithub(
    [{ ...base, projectId: "p-alpha", projectName: "Alpha", runs: [queued, running, passed, failed, cancelled], jobs }],
    { [ORG]: [] },
  );

  const out = listOutput(await service.list({}));
  await expectMatchesContract(out);
  const project = projectById(out, "p-alpha");

  expect(queuedRuns(project)).toHaveLength(1);
  expect(runningRuns(project)).toHaveLength(1);
  expect(completedRuns(project)).toHaveLength(3);
  expect(containsValue(queuedRuns(project), queued.html_url)).toBe(true);
  expect(containsValue(runningRuns(project), running.html_url)).toBe(true);
  for (const run of [passed, failed, cancelled]) {
    expect(containsValue(completedRuns(project), run.html_url)).toBe(true);
  }

  const pairs = [[queuedRuns(project), queued], [runningRuns(project), running], [completedRuns(project), passed]] as const;
  for (const [bucket, run] of pairs) {
    const got = findByValue(bucket, run.html_url);
    expect(containsValue(got, run.name)).toBe(true);
    expect(containsValue(got, run.head_branch)).toBe(true);
    expect(deepScalars(got).some((v) => typeof v === "string" && Date.parse(v) === Date.parse(run.run_started_at))).toBe(true);
  }

  const conclusions = [passed, failed, cancelled].map((run) => runConclusion(findByValue(completedRuns(project), run.html_url)));
  for (const c of conclusions) expect(c).toBeDefined();
  expect(new Set(conclusions).size).toBe(3);
});

it("标准 2：最近跑完的最多 10 条（给 15 条），按时间新的在前", async () => {
  const base = orgRepo("beta-repo");
  const completed = [...Array(15).keys()].map((i) =>
    ghRun(base, { status: "completed", conclusion: "success", run_started_at: new Date(Date.UTC(2026, 11, 1, i)).toISOString() }),
  );
  // 故意打乱顺序给出
  const shuffled = [...completed.slice(7), ...completed.slice(0, 7).reverse()];
  const { service } = fakeGithub([{ ...base, projectId: "p-beta", projectName: "Beta", runs: shuffled }], { [ORG]: [] });

  const out = listOutput(await service.list({}));
  const got = completedRuns(projectById(out, "p-beta"));
  const expected = [...completed].reverse().slice(0, 10).map((r) => r.html_url);
  expect(got).toHaveLength(10);
  expect(got.map((run) => expected.find((url) => containsValue(run, url)))).toEqual(expected);
});

it("标准 3：正在跑的任务在哪台机器——自托管 / GitHub 的机器 / 还没分到，机器名和任务链接都对", async () => {
  const base = orgRepo("gamma-repo");
  const running = ghRun(base, { status: "in_progress" });
  const selfJob = ghJob({ name: "job-self", runner_name: "box-alpha-01", runner_group_name: "Default" });
  const hostedJob = ghJob({ name: "job-hosted", runner_name: "GitHub Actions 7", runner_group_name: "GitHub Actions", labels: ["ubuntu-latest"] });
  const waitingJob = ghJob({ name: "job-waiting", status: "queued", runner_name: null, runner_group_name: null });
  const { service } = fakeGithub(
    [{ ...base, projectId: "p-gamma", projectName: "Gamma", runs: [running], jobs: { [running.id]: [selfJob, hostedJob, waitingJob] } }],
    { [ORG]: [ghRunner("box-alpha-01", "online", true, ["self-hosted", "linux"])] },
  );

  const out = listOutput(await service.list({}));
  await expectMatchesContract(out);
  const jobs = runJobs(findByValue(runningRuns(projectById(out, "p-gamma")), running.html_url));
  expect(jobs).toHaveLength(3);
  // 每个任务带链接（按原样的 html_url 找得到）和任务名
  for (const job of [selfJob, hostedJob, waitingJob]) {
    expect(containsValue(findByValue(jobs, job.html_url), job.name)).toBe(true);
  }

  const self = jobRunner(findByValue(jobs, selfJob.html_url));
  expect(isSelfHostedKind(self.kind)).toBe(true);
  expect(self.name).toBe("box-alpha-01");

  const hosted = jobRunner(findByValue(jobs, hostedJob.html_url));
  expect(isGithubKind(hosted.kind)).toBe(true);
  expect(hosted.name).toBe("GitHub Actions 7");

  const waiting = jobRunner(findByValue(jobs, waitingJob.html_url));
  expect(isUnassignedKind(waiting.kind)).toBe(true);
  expect(waiting.name ?? null).toBeNull();

  expect(new Set([self.kind, hosted.kind, waiting.kind]).size).toBe(3);
});

it("标准 4：组织仓库给组织的机器，个人仓库走仓库级机器接口，同组织两个项目机器接口只调一次", async () => {
  const orgA = orgRepo("delta-one");
  const orgB = orgRepo("delta-two");
  const personal: RepoRef = { owner: "example-user", repo: "solo-repo", ownerType: "User" };
  const done = (r: RepoRef) => [ghRun(r, { status: "completed", conclusion: "success" })];
  const { service, calls } = fakeGithub(
    [
      { ...orgA, projectId: "p-d1", projectName: "D1", runs: done(orgA) },
      { ...orgB, projectId: "p-d2", projectName: "D2", runs: done(orgB) },
      { ...personal, projectId: "p-solo", projectName: "Solo", runs: done(personal), repoRunners: [ghRunner("home-box", "online", false, ["self-hosted", "macOS"])] },
    ],
    { [ORG]: [ghRunner("org-box-1", "online", true, ["self-hosted", "linux", "gpu"]), ghRunner("org-box-2", "offline", false, ["self-hosted", "linux"])] },
  );

  const out = listOutput(await service.list({}));
  await expectMatchesContract(out);

  for (const id of ["p-d1", "p-d2"]) {
    const runners = runnerList(projectById(out, id)) ?? [];
    const box1 = findByValue(runners, "org-box-1");
    const box2 = findByValue(runners, "org-box-2");
    expect([runnerOnline(box1), runnerOnline(box2)]).toEqual([true, false]);
    expect([runnerBusy(box1), runnerBusy(box2)]).toEqual([true, false]);
    expect(containsValue(box1, "gpu") && containsValue(box1, "linux")).toBe(true);
  }
  const home = findByValue(runnerList(projectById(out, "p-solo")) ?? [], "home-box");
  expect(runnerOnline(home)).toBe(true);
  expect(runnerBusy(home)).toBe(false);
  expect(containsValue(home, "macOS")).toBe(true);

  expect(calls.filter((p) => stripPath(p) === `orgs/${ORG}/actions/runners`)).toHaveLength(1);
  expect(calls.filter((p) => stripPath(p) === "repos/example-user/solo-repo/actions/runners")).toHaveLength(1);
  expect(calls.some((p) => stripPath(p) === "orgs/example-user/actions/runners")).toBe(false);
});
