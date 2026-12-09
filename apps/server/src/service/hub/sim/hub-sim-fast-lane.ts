// #283（237-5a）验收用：快车道中枢级模拟的驱动（每步都经公开入口），并转出模拟世界本身。
// 假定的新接口见 hub-sim-fast-lane-world.ts 开头与提交说明。
import { WorkGroupIdSchema, type Identity, type SubTaskState, type WorkGroupId, type WorkGroupTrack } from "@orca-board/contract";
import { z } from "zod";
import { SIM_IDS } from "../hub-sim-env.ts";
import type { HubGitHubWorkItemSnapshot } from "../index.ts";
import {
  FAKE_PR_NUMBER, FL283, FROZEN_PATHS, IMPL_PATH, OWNER, SEALED_TEST_CONTENT, SEALED_TEST_PATH, describeValue, outcomeOf, roleIdentity,
  type CallOutcome, type FastLaneSim,
} from "./hub-sim-fast-lane-world.ts";

export * from "./hub-sim-fast-lane-world.ts";

// ---------- 驱动：沿快车道正常路径往前走（每步都经公开入口） ----------

export async function startGroup(sim: FastLaneSim, allowedPaths: readonly string[] = FROZEN_PATHS): Promise<WorkGroupId> {
  await sim.hub.start();
  const res = await outcomeOf(() => sim.hub.startFastLane(OWNER, { projectId: SIM_IDS.projectId, issueNumber: FL283.issue, allowedPaths: [...allowedPaths] }));
  if (!res.accepted) throw new Error(`startFastLane rejected: ${describeValue(res.value)}`);
  sim.wg = z.object({ workGroupId: WorkGroupIdSchema }).parse(res.value).workGroupId;
  await sim.settle();
  return sim.wg;
}

export function stageTests(sim: FastLaneSim, files: readonly { readonly path: string; readonly content: string }[] = [{ path: SEALED_TEST_PATH, content: SEALED_TEST_CONTENT }]): Promise<CallOutcome> {
  return outcomeOf(() => sim.hub.submitRoleReport(roleIdentity("verifier", sim.requireWg()), {
    kind: "acceptance_tests_staged", workGroupId: sim.requireWg(), issueNumber: FL283.issue,
    testFiles: files.map((f) => ({ path: f.path, content: f.content })),
  }));
}

export function completeWork(sim: FastLaneSim, commitSha: string = sim.headSha): Promise<CallOutcome> {
  return outcomeOf(() => sim.hub.submitRoleReport(roleIdentity("worker", sim.requireWg()), {
    kind: "worker_completed", workGroupId: sim.requireWg(), issueNumber: FL283.issue, prNumber: FAKE_PR_NUMBER,
    commitSha, changedPaths: [IMPL_PATH, SEALED_TEST_PATH], summary: "implementation done, waiting for CI",
  }));
}

export function verify(sim: FastLaneSim, verdict: "passed" | "rejected", commitSha: string = sim.headSha): Promise<CallOutcome> {
  return outcomeOf(() => sim.hub.submitRoleReport(roleIdentity("verifier", sim.requireWg()), {
    kind: "verification_completed", workGroupId: sim.requireWg(), issueNumber: FL283.issue, commitSha, verdict,
    feedback: verdict === "passed" ? "all acceptance tests pass" : "one acceptance test fails",
  }));
}

export function decideMerge(sim: FastLaneSim, decision: "approve" | "reject", expectedCommitSha: string = sim.headSha, caller: Identity = OWNER): Promise<CallOutcome> {
  return outcomeOf(() => sim.hub.decideMerge(caller, { workGroupId: sim.requireWg(), issueNumber: FL283.issue, expectedCommitSha, decision }));
}

/** CI 结论走中枢通用入口（同提交哈希）；poll_ci 先跑过也没关系，重复的会被忽略。 */
export async function passCi(sim: FastLaneSim): Promise<void> {
  await sim.settle();
  if (sim.subTaskState() !== "awaiting_ci") return;
  await sim.hub.handleEvent({
    eventId: `ci:${sim.headSha}`, triggerEvent: "ci_passed", projectId: SIM_IDS.projectId, workGroupId: sim.requireWg(),
    issueNumber: FL283.issue, layer: "sub_task", subjectKey: `${String(FAKE_PR_NUMBER)}:${sim.headSha}`,
    payload: { headSha: sim.headSha, prNumber: FAKE_PR_NUMBER },
  });
  await sim.settle();
}

function expectState(sim: FastLaneSim, allowed: readonly string[], step: string): void {
  const st = sim.subTaskState();
  if (!allowed.includes(st)) throw new Error(`after ${step} sub task should be ${allowed.join(" / ")}, got ${st}`);
}

export async function driveToWorking(sim: FastLaneSim): Promise<void> {
  await startGroup(sim);
  expectState(sim, ["awaiting_acceptance_tests"], "startFastLane");
  const staged = await stageTests(sim);
  if (!staged.accepted) throw new Error(`acceptance_tests_staged rejected: ${describeValue(staged.value)}`);
  await sim.settle();
  expectState(sim, ["working"], "acceptance_tests_staged");
}

export async function driveToAwaitingVerification(sim: FastLaneSim): Promise<void> {
  await driveToWorking(sim);
  const done = await completeWork(sim);
  if (!done.accepted) throw new Error(`worker_completed rejected: ${describeValue(done.value)}`);
  await passCi(sim);
  expectState(sim, ["awaiting_verification"], "ci_passed");
}

/** 验收通过之后由 inspect_for_merge 接着跑；返回时已跑完到点动作。 */
export async function driveThroughVerification(sim: FastLaneSim): Promise<void> {
  await driveToAwaitingVerification(sim);
  const v = await verify(sim, "passed");
  if (!v.accepted) throw new Error(`verification_completed rejected: ${describeValue(v.value)}`);
  await sim.settle();
}

export async function driveToAwaitingOwnerApproval(sim: FastLaneSim): Promise<void> {
  await driveThroughVerification(sim);
  expectState(sim, ["awaiting_owner_merge_approval"], "inspect_for_merge");
}

/** 造任意小工单状态（快车道或完整工作组），headSha 先经合法 worker_completed 写入。 */
export async function seedSubTaskAt(sim: FastLaneSim, state: SubTaskState, track: WorkGroupTrack): Promise<void> {
  if (track === "fast_track") {
    if (state === "queued" || state === "awaiting_acceptance_tests") { await startGroup(sim); sim.forceSubTaskState(state); return; }
    await driveToWorking(sim);
    await completeWork(sim);
    await sim.settle();
    sim.forceSubTaskState(state);
    return;
  }
  await sim.hub.start();
  sim.wg = WorkGroupIdSchema.parse("m1:wgfull283");
  sim.hub.initWorkGroup({ workGroupId: sim.wg, projectId: SIM_IDS.projectId, issueNumber: FL283.wgIssueForFull, track: "full", initialState: "executing" });
  sim.hub.initSubTask({ workGroupId: sim.wg, issueNumber: FL283.issue, projectId: SIM_IDS.projectId, initialState: "working" });
  await sim.hub.handleEvent({
    eventId: `wc:${sim.headSha}`, triggerEvent: "worker_completed", projectId: SIM_IDS.projectId, workGroupId: sim.wg,
    issueNumber: FL283.issue, layer: "sub_task", subjectKey: `${String(FAKE_PR_NUMBER)}:${sim.headSha}`,
    payload: { headSha: sim.headSha, prNumber: FAKE_PR_NUMBER },
  });
  await sim.settle();
  sim.forceSubTaskState(state);
}

/** 超预算事件：小工单层、工作组层各投一次（实现挂在哪层都能接住；第二次落在终态上应无效）。 */
export async function fireBudgetExceeded(sim: FastLaneSim, tag = "1"): Promise<void> {
  for (const layer of ["sub_task", "work_group"] as const) {
    await sim.hub.handleEvent({
      eventId: `budget:${tag}:${layer}`, triggerEvent: "token_budget_exceeded", projectId: SIM_IDS.projectId,
      workGroupId: sim.requireWg(), issueNumber: FL283.issue, layer, subjectKey: `budget:${tag}:${layer}`,
      payload: { usedTokens: 2_000_001, budgetLimitTokens: 2_000_000 },
    });
  }
  await sim.settle();
}

export function mergedGithubItem(sim: FastLaneSim): HubGitHubWorkItemSnapshot {
  return { projectId: SIM_IDS.projectId, workGroupId: sim.requireWg(), issueNumber: FL283.issue, prNumber: FAKE_PR_NUMBER, prMerged: true, ciStatus: "passed", headSha: sim.headSha };
}
