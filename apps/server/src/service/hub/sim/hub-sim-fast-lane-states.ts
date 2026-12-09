// #266 验收用：快车道非熔断终态（escalated / stopped_for_owner）的内核夹具规则与模拟环境搭建。
// 夹具规则只用来把工作组推进终态，触发事件都取主干已有的事件名（不依赖快车道新事件的载荷格式），
// 进终态后的收口（退役角色、清收件箱、写告警、放范围锁晋升排队组）由中枢自己做，夹具规则不声明 effects。
import {
  AgentIdSchema,
  WorkGroupIdSchema,
  type HubTriggerEvent,
  type WorkGroupId,
} from "@orca-board/contract";
import { HubSimWorld } from "../hub-sim-driver.ts";
import { SIM_IDS, makeTerminalState } from "../hub-sim-env.ts";
import type { HubTransitionRule } from "../hub-types.ts";
import { DEFAULT_HUB_RULES, buildRoleSlotKey } from "../hub-wake-rules.ts";

export const FL = {
  wg: WorkGroupIdSchema.parse("m1:wgfl266a"),
  wgIssue: 9266,
  issue: 266,
  queuedWg: WorkGroupIdSchema.parse("m1:wgfl266b"),
  queuedWgIssue: 9267,
  worker: AgentIdSchema.parse("m1:simfl266w"),
  verifier: AgentIdSchema.parse("m1:simfl266v"),
  headSha: "2662662662662662662662662662662662662660",
  prNumber: 7266,
  sharedPath: "apps/server/src/fast-lane-fixture/shared.ts",
  holderOnlyPath: "apps/server/src/fast-lane-fixture/holder.ts",
  queuedOnlyPath: "docs/fast-lane-fixture/queued.md",
} as const;

export const FL_WORKER_SLOT = buildRoleSlotKey({
  projectId: SIM_IDS.projectId, workGroupId: FL.wg, issueNumber: FL.issue, role: "worker",
});

/** 小工单层进终态用的触发事件：escalated 走一条、stopped_for_owner 走另一条（都从 rework_required 出发）。 */
export const FL_TERMINAL_TRIGGERS = {
  escalated: "audit_failed_code",
  stopped_for_owner: "audit_failed_plan_or_issue",
} as const satisfies Readonly<Record<string, HubTriggerEvent>>;

const SUB_TASK_BASE = {
  layer: "sub_task", tracks: ["fast_track"], targetRole: null, promptTemplateKey: null,
  counterScope: "sub_task", maxTriggerCount: null,
} as const;

/** 内核夹具规则（fast_track）：只负责把状态推到终态，不声明任何 effects。 */
const FL_FIXTURE_RULES: readonly HubTransitionRule[] = [
  { ...SUB_TASK_BASE, ruleId: "wr:fl266-done", fromState: "working", triggerEvent: "worker_completed", toState: "awaiting_ci" },
  {
    ...SUB_TASK_BASE, ruleId: "wr:fl266-ci-failed", fromState: "awaiting_ci", triggerEvent: "ci_failed",
    toState: "rework_required", targetRole: "worker", promptTemplateKey: "wake_worker_fix_ci",
  },
  {
    ...SUB_TASK_BASE, ruleId: "wr:fl266-escalate", fromState: "rework_required", triggerEvent: FL_TERMINAL_TRIGGERS.escalated,
    toState: "escalated_to_full_track", alsoTransitionWorkGroupTo: "escalated",
  },
  {
    ...SUB_TASK_BASE, ruleId: "wr:fl266-stop", fromState: "rework_required", triggerEvent: FL_TERMINAL_TRIGGERS.stopped_for_owner,
    toState: "stopped_for_owner", alsoTransitionWorkGroupTo: "stopped_for_owner",
  },
  {
    ruleId: "wr:fl266-stuck-stop", layer: "work_group", tracks: ["fast_track"], fromState: "executing",
    triggerEvent: "alarm_fact_check_stuck", toState: "stopped_for_owner", targetRole: null,
    promptTemplateKey: null, counterScope: "work_group", maxTriggerCount: null,
  },
];

export interface FastLaneStatesWorldOptions {
  /** 另建一个完整工作组停在 awaiting_scope_lock，供范围锁排队用。 */
  readonly withQueuedWorkGroup?: boolean;
}

/**
 * 同时加载 DEFAULT_HUB_RULES（full）和快车道内核夹具规则；建一个 fast_track 工作组（executing）、
 * 一张小工单（working）和工人、验收两个槽位。
 */
export function createFastLaneStatesWorld(options: FastLaneStatesWorldOptions = {}): HubSimWorld {
  const world = new HubSimWorld({ rules: [...DEFAULT_HUB_RULES, ...FL_FIXTURE_RULES] });
  for (const agentId of [FL.worker, FL.verifier]) {
    world.terminals.set(agentId, makeTerminalState(agentId, world.clock.nowMsValue(), "idle"));
  }
  world.hub.initWorkGroup({
    workGroupId: FL.wg, projectId: SIM_IDS.projectId, issueNumber: FL.wgIssue, track: "fast_track", initialState: "executing",
  });
  world.hub.initSubTask({ workGroupId: FL.wg, issueNumber: FL.issue, projectId: SIM_IDS.projectId, initialState: "working" });
  for (const [agentId, role] of [[FL.worker, "worker"], [FL.verifier, "verifier"]] as const) {
    world.hub.registerRole({
      agentId, terminalId: world.terminals.get(agentId)?.terminalId ?? null,
      projectId: SIM_IDS.projectId, workGroupId: FL.wg, issueNumber: FL.issue, role,
    });
  }
  if (options.withQueuedWorkGroup === true) {
    world.hub.initWorkGroup({
      workGroupId: FL.queuedWg, projectId: SIM_IDS.projectId, issueNumber: FL.queuedWgIssue, track: "full",
      initialState: "awaiting_scope_lock",
    });
  }
  return world;
}

export function fireFastLaneSubTaskEvent(world: HubSimWorld, triggerEvent: HubTriggerEvent, subjectKey: string): Promise<unknown> {
  return world.hub.handleEvent({
    eventId: `ev:${subjectKey}`, triggerEvent, projectId: SIM_IDS.projectId,
    workGroupId: FL.wg, issueNumber: FL.issue, layer: "sub_task", subjectKey,
    payload: { headSha: FL.headSha, prNumber: FL.prNumber },
  });
}

/** 让工人忙着，再经合法的 worker_completed 写入 headSha，随后 ci_failed 打回：工人收件箱里留 1 条待送消息。 */
export async function driveToReworkWithPendingWake(world: HubSimWorld): Promise<void> {
  const worker = world.terminals.get(FL.worker);
  if (worker !== undefined) {
    worker.status = "working"; worker.busy = true; worker.statusChangedAtMs = world.clock.nowMsValue();
  }
  await fireFastLaneSubTaskEvent(world, "worker_completed", "fl266-done");
  await fireFastLaneSubTaskEvent(world, "ci_failed", "fl266-ci-failed");
}

/** 申请范围锁（同步或异步实现都能接）。 */
export async function requestScopeLock(world: HubSimWorld, workGroupId: WorkGroupId, allowedPaths: readonly string[]): Promise<void> {
  await Promise.resolve(world.hub.requestScopeLock({ projectId: SIM_IDS.projectId, workGroupId, allowedPaths }));
  await world.hub.drain();
}

/** 组内收件箱里 pending 与 parked 的行数（验收 3c③ 的口径）。 */
export function pendingOrParkedInboxCount(world: HubSimWorld, workGroupId: WorkGroupId): number {
  return (["pending", "parked"] as const)
    .flatMap((status) => world.repo.listInboxByStatus(status))
    .filter((m) => m.workGroupId === workGroupId).length;
}

/** hub_events 里某工作组某触发事件的行数（不分处理状态）。 */
export function eventCountFor(world: HubSimWorld, workGroupId: WorkGroupId, triggerEvent: string): number {
  return (["pending", "processed", "halted", "archived"] as const)
    .flatMap((status) => world.repo.listEventsByStatus(status))
    .filter((e) => e.workGroupId === workGroupId && e.triggerEvent === triggerEvent).length;
}

export function unresolvedAlertCount(world: HubSimWorld, workGroupId: WorkGroupId): number {
  return world.hub.listAlerts().filter((a) => a.workGroupId === workGroupId && a.resolvedAt === null).length;
}
