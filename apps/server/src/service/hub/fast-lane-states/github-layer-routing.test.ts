// #266 3c⑥：快车道工作组收到 PR 合入、CI 结果这类 GitHub 事件时落到 sub_task 层；完整工作组同类事件照旧落在原来的层。
// 走断线重连对齐（reconcileAfterReconnect → fetchGitHubSnapshot），看对齐写进 hub_events 的那一行落在哪一层。
// 小工单的 headSha 只经合法的 worker_completed 写入，GitHub 快照带的提交哈希与之相同。
// 快车道小工单推到 awaiting_owner_merge_approval / merging 用的是内核夹具规则（触发事件取主干已有事件名）。
import { WorkGroupIdSchema, type HubTriggerEvent, type WorkGroupId, type WorkGroupTrack } from "@orca-board/contract";
import { describe, expect, it } from "vitest";
import { HubSimWorld } from "../hub-sim-driver.ts";
import { SIM_IDS } from "../hub-sim-env.ts";
import type { HubTransitionRule } from "../hub-types.ts";
import { DEFAULT_HUB_RULES } from "../hub-wake-rules.ts";

const ISSUE = 266;
const PR = 7266;
const SHA = "2662662662662662662662662662662662662661";

const FT_RULE_BASE = {
  layer: "sub_task", tracks: ["fast_track"], targetRole: null, promptTemplateKey: null,
  counterScope: "sub_task", maxTriggerCount: null,
} as const;

const ROUTING_FIXTURE_RULES: readonly HubTransitionRule[] = [
  { ...FT_RULE_BASE, ruleId: "wr:fl266r-done", fromState: "working", triggerEvent: "worker_completed", toState: "awaiting_ci" },
  { ...FT_RULE_BASE, ruleId: "wr:fl266r-approval", fromState: "awaiting_ci", triggerEvent: "verification_passed", toState: "awaiting_owner_merge_approval" },
  { ...FT_RULE_BASE, ruleId: "wr:fl266r-merging", fromState: "awaiting_owner_merge_approval", triggerEvent: "audit_passed", toState: "merging" },
];

interface RoutingCase {
  readonly label: string;
  readonly track: WorkGroupTrack;
  /** worker_completed 之后依次投的事件（把小工单推到要测的状态）。 */
  readonly path: readonly HubTriggerEvent[];
  readonly subTaskState: string;
  readonly github: { readonly prMerged: boolean; readonly ciStatus: "pending" | "passed" | "failed" };
  readonly expected: string;
}

const FAST_LANE_CASES: readonly RoutingCase[] = [
  { label: "ft-merging", track: "fast_track", path: ["verification_passed", "audit_passed"], subTaskState: "merging", github: { prMerged: true, ciStatus: "passed" }, expected: "pr_merged@sub_task" },
  { label: "ft-approval", track: "fast_track", path: ["verification_passed"], subTaskState: "awaiting_owner_merge_approval", github: { prMerged: true, ciStatus: "passed" }, expected: "pr_merged@sub_task" },
  { label: "ft-ci-pass", track: "fast_track", path: [], subTaskState: "awaiting_ci", github: { prMerged: false, ciStatus: "passed" }, expected: "ci_passed@sub_task" },
  { label: "ft-ci-fail", track: "fast_track", path: [], subTaskState: "awaiting_ci", github: { prMerged: false, ciStatus: "failed" }, expected: "ci_failed@sub_task" },
];

const FULL_CASES: readonly RoutingCase[] = [
  { label: "full-merge", track: "full", path: ["ci_passed", "verification_passed"], subTaskState: "awaiting_merge", github: { prMerged: true, ciStatus: "passed" }, expected: "pr_merged@sub_task" },
  { label: "full-verify", track: "full", path: ["ci_passed"], subTaskState: "awaiting_verification", github: { prMerged: true, ciStatus: "passed" }, expected: "pr_merged@work_group" },
  { label: "full-ci", track: "full", path: [], subTaskState: "awaiting_ci", github: { prMerged: false, ciStatus: "passed" }, expected: "ci_passed@sub_task" },
];

function wgOf(label: string): WorkGroupId {
  return WorkGroupIdSchema.parse(`m1:wg266${label.replace(/-/gu, "")}`);
}

function sendSubTaskEvent(world: HubSimWorld, wg: WorkGroupId, triggerEvent: HubTriggerEvent, subjectKey: string): Promise<unknown> {
  return world.hub.handleEvent({
    eventId: `ev:${subjectKey}`, triggerEvent, projectId: SIM_IDS.projectId, workGroupId: wg, issueNumber: ISSUE,
    layer: "sub_task", subjectKey, payload: { headSha: SHA, prNumber: PR },
  });
}

/** 每个用例一个工作组：小工单从 working 经 worker_completed 写入 headSha，再按 path 推到要测的状态。 */
async function seedCases(world: HubSimWorld, cases: readonly RoutingCase[]): Promise<Readonly<Record<string, string>>> {
  const states: Record<string, string> = {};
  for (const [i, c] of cases.entries()) {
    const wg = wgOf(c.label);
    world.hub.initWorkGroup({ workGroupId: wg, projectId: SIM_IDS.projectId, issueNumber: 9300 + i, track: c.track, initialState: "executing" });
    world.hub.initSubTask({ workGroupId: wg, issueNumber: ISSUE, projectId: SIM_IDS.projectId, initialState: "working" });
    await sendSubTaskEvent(world, wg, "worker_completed", `${c.label}-done`);
    for (const [j, ev] of c.path.entries()) await sendSubTaskEvent(world, wg, ev, `${c.label}-${String(j)}`);
    states[c.label] = `${String(world.hub.getSubTask(wg, ISSUE)?.state)}/${String(world.hub.getSubTask(wg, ISSUE)?.headSha)}`;
  }
  return states;
}

/** 重连对齐写进 hub_events 的 GitHub 事件：每组「触发事件@层」。 */
function reconciledGitHubEvents(world: HubSimWorld, cases: readonly RoutingCase[]): Readonly<Record<string, readonly string[]>> {
  const all = (["pending", "processed", "halted", "archived"] as const).flatMap((s) => world.repo.listEventsByStatus(s));
  return Object.fromEntries(cases.map((c) => [
    c.label,
    all.filter((e) => e.eventId.startsWith("gh:") && e.workGroupId === wgOf(c.label)).map((e) => `${e.triggerEvent}@${e.layer}`),
  ]));
}

async function routeThroughReconnect(cases: readonly RoutingCase[]): Promise<{
  readonly states: Readonly<Record<string, string>>;
  readonly routed: Readonly<Record<string, readonly string[]>>;
}> {
  const world = new HubSimWorld({ rules: [...DEFAULT_HUB_RULES, ...ROUTING_FIXTURE_RULES] });
  try {
    world.githubItems.clear();
    await world.hub.start();
    const states = await seedCases(world, cases);
    for (const c of cases) {
      world.githubItems.set(wgOf(c.label), {
        projectId: SIM_IDS.projectId, workGroupId: wgOf(c.label), issueNumber: ISSUE, prNumber: PR, headSha: SHA,
        ciStatus: c.github.ciStatus, prMerged: c.github.prMerged,
      });
    }
    await world.hub.reconcileAfterReconnect();
    await world.hub.drain();
    return { states, routed: reconciledGitHubEvents(world, cases) };
  } finally {
    world.close();
  }
}

function expectedStates(cases: readonly RoutingCase[]): Readonly<Record<string, string>> {
  return Object.fromEntries(cases.map((c) => [c.label, `${c.subTaskState}/${SHA}`]));
}

function expectedRouting(cases: readonly RoutingCase[]): Readonly<Record<string, readonly string[]>> {
  return Object.fromEntries(cases.map((c) => [c.label, [c.expected]]));
}

describe("#266 3c⑥ 重连对齐时 GitHub 事件按轨道分层", () => {
  it("#266 3c⑥ 快车道工作组：merging / 等交办人点头时 PR 已合入、等 CI 时 CI 通过或失败，对齐写进的 GitHub 事件都落在 sub_task 层", async () => {
    const { states, routed } = await routeThroughReconnect(FAST_LANE_CASES);
    expect(states, "前提：快车道小工单已推到要测的状态，headSha 经 worker_completed 写入").toEqual(expectedStates(FAST_LANE_CASES));
    expect(routed).toEqual(expectedRouting(FAST_LANE_CASES));
  });

  it("#266 3c⑥ 完整工作组同类 GitHub 事件照旧：awaiting_merge 时合入落 sub_task、其余状态合入落 work_group、CI 结果落 sub_task", async () => {
    const { states, routed } = await routeThroughReconnect(FULL_CASES);
    expect(states, "前提：完整工作组小工单已推到要测的状态").toEqual(expectedStates(FULL_CASES));
    expect(routed).toEqual(expectedRouting(FULL_CASES));
  });
});
