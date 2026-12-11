// 验收测试：#530 标准 5–8（出错隔离、按项目筛选、跑完的不拉任务）。
import { expect, it } from "vitest";
import {
  ORG,
  completedRuns,
  containsValue,
  expectMatchesContract,
  expectUnknownProjectError,
  fakeGithub,
  findByValue,
  ghJob,
  ghRun,
  isGithubKind,
  isSelfHostedKind,
  jobRunner,
  listOutput,
  orgRepo,
  projectById,
  projectsOf,
  runJobs,
  runnerList,
  runnersPart,
  runningRuns,
  type FakeRepo,
  type RepoRef,
} from "./ci-service-test-helpers.ts";

it("标准 5：机器接口抛 no_access 时，机器标明读不到和原因，运行照常返回，机器种类按组名判", async () => {
  const base = orgRepo("epsilon-repo");
  const running = ghRun(base, { status: "in_progress" });
  const done = ghRun(base, { status: "completed", conclusion: "success" });
  const selfJob = ghJob({ name: "job-self", runner_name: "box-beta-02", runner_group_name: "Default" });
  const hostedJob = ghJob({ name: "job-hosted", runner_name: "GitHub Actions 9", runner_group_name: "GitHub Actions" });
  const { service } = fakeGithub(
    [{ ...base, projectId: "p-eps", projectName: "Eps", runs: [running, done], jobs: { [running.id]: [selfJob, hostedJob] } }],
    { [ORG]: "no_access" },
  );

  const out = listOutput(await service.list({}));
  await expectMatchesContract(out);
  const project = projectById(out, "p-eps");

  expect(containsValue(runnersPart(project), "no_access")).toBe(true);
  expect(runnerList(project) ?? []).toHaveLength(0);

  expect(containsValue(completedRuns(project), done.html_url)).toBe(true);
  const jobs = runJobs(findByValue(runningRuns(project), running.html_url));
  expect(isSelfHostedKind(jobRunner(findByValue(jobs, selfJob.html_url)).kind)).toBe(true);
  expect(isGithubKind(jobRunner(findByValue(jobs, hostedJob.html_url)).kind)).toBe(true);
});

it("标准 6：两个项目，一个的运行接口抛 timeout，另一个照常；出错的标明出错种类", async () => {
  const bad = orgRepo("zeta-bad");
  const good = orgRepo("zeta-good");
  const goodRun = ghRun(good, { status: "completed", conclusion: "failure" });
  const { service } = fakeGithub(
    [
      { ...bad, projectId: "p-bad", projectName: "Bad", runs: [], runsError: "timeout" },
      { ...good, projectId: "p-good", projectName: "Good", runs: [goodRun] },
    ],
    { [ORG]: [] },
  );

  const out = listOutput(await service.list({}));
  await expectMatchesContract(out);
  expect(containsValue(projectById(out, "p-bad"), "timeout")).toBe(true);
  const goodProject = projectById(out, "p-good");
  expect(containsValue(completedRuns(goodProject), goodRun.html_url)).toBe(true);
  expect(containsValue(goodProject, "timeout")).toBe(false);
});

it("标准 7：带 projectId 只返回这个项目、只调这个项目的接口；不认识的 projectId 返回约定的错", async () => {
  const one = orgRepo("eta-one");
  const other: RepoRef = { owner: "other-org", repo: "eta-two", ownerType: "Organization" };
  const oneRun = ghRun(one, { status: "in_progress" });
  const repos: FakeRepo[] = [
    { ...one, projectId: "p-one", projectName: "One", runs: [oneRun] },
    { ...other, projectId: "p-two", projectName: "Two", runs: [ghRun(other, { status: "in_progress" })] },
  ];
  const { service, calls } = fakeGithub(repos, { [ORG]: [], "other-org": [] });

  const out = listOutput(await service.list({ projectId: "p-one" }));
  await expectMatchesContract(out);
  expect(projectsOf(out)).toHaveLength(1);
  expect(containsValue(runningRuns(projectById(out, "p-one")), oneRun.html_url)).toBe(true);
  expect(calls.length).toBeGreaterThan(0);
  for (const path of calls) {
    expect(path).not.toMatch(/other-org|eta-two/u);
  }

  const fresh = fakeGithub(repos, { [ORG]: [], "other-org": [] });
  await expectUnknownProjectError(() => fresh.service.list({ projectId: "p-nope" }));
  expect(fresh.calls).toHaveLength(0);
});

it("标准 8：ghApi 被调的路径里没有跑完的运行的 /jobs", async () => {
  const base = orgRepo("theta-repo");
  const queued = ghRun(base, { status: "queued" });
  const running = ghRun(base, { status: "in_progress" });
  const done = [1, 2, 3].map(() => ghRun(base, { status: "completed", conclusion: "success" }));
  const { service, calls } = fakeGithub(
    [{ ...base, projectId: "p-theta", projectName: "Theta", runs: [queued, running, ...done], jobs: { [running.id]: [ghJob({ name: "j" })] } }],
    { [ORG]: [] },
  );

  await service.list({});
  const jobCalls = calls.filter((p) => /\/jobs(\?|$)/u.test(p));
  for (const run of done) {
    expect(jobCalls.some((p) => p.includes(`/runs/${String(run.id)}/jobs`))).toBe(false);
  }
  expect(jobCalls.some((p) => p.includes(`/runs/${String(running.id)}/jobs`))).toBe(true);
});
