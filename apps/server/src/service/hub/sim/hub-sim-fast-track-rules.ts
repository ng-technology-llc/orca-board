// #260 验收测试用的 fast_track 夹具规则表与模拟环境搭建。
// 夹具只用主干合同里已有的状态名和触发事件名（不依赖别的小单加的状态），
// 规则字段名（tracks / counterGroup / effects / alsoTransitionWorkGroupTo）和 ADR 0023 第 2 节一致。
import {
  AgentIdSchema,
  WorkGroupIdSchema,
  type AgentId,
  type HubTriggerEvent,
  type SubTaskState,
  type WorkGroupId,
  type WorkGroupState,
} from "@orca-board/contract";
import { HubSimWorld } from "../hub-sim-driver.ts";
import { SIM_IDS, makeTerminalState } from "../hub-sim-env.ts";
import type { HubRuleAppliedEvent, HubTransitionRule } from "../hub-types.ts";
import { DEFAULT_HUB_RULES, buildRoleSlotKey } from "../hub-wake-rules.ts";

const FT_RULE = {
  ciFailed: "wr:ft-st-ci-failed",
  verifyRejected: "wr:ft-st-verify-rejected",
  auditFailed: "wr:ft-st-audit-failed",
  reworkDone: "wr:ft-st-rework-done",
  ciPassed: "wr:ft-st-ci-passed",
  verifyPassed: "wr:ft-st-verify-passed",
} as const;

/** 共享计数组的 3 条规则：每条的来源状态、触发事件、命中后的返工态。 */
export const FT_GROUP_RULES = [
  { ruleId: FT_RULE.ciFailed, fromState: "awaiting_ci", triggerEvent: "ci_failed" },
  { ruleId: FT_RULE.verifyRejected, fromState: "awaiting_verification", triggerEvent: "verification_rejected" },
  { ruleId: FT_RULE.auditFailed, fromState: "awaiting_merge", triggerEvent: "audit_failed_code" },
] as const satisfies readonly { ruleId: string; fromState: SubTaskState; triggerEvent: HubTriggerEvent }[];


export const FT_WG_AFTER_FIRST_HIT: WorkGroupState = "awaiting_divergence_decision";
export const FT_WG_AFTER_CAP: WorkGroupState = "awaiting_final_report";
export const FT_ST_AFTER_CAP: SubTaskState = "cancelled";

const GROUP_EFFECTS_ON_FIRST_HIT = [
  { kind: "arm_alarm", target: "slot", role: "worker" },
  { kind: "set_desired_action", action: "poll_ci" },
] as const;

const CAP_REACHED = {
  toState: FT_ST_AFTER_CAP,
  alsoTransitionWorkGroupTo: FT_WG_AFTER_CAP,
  effects: [
    { kind: "cancel_alarms", target: "slot", role: "worker" },
    { kind: "set_desired_action", action: null },
  ],
} as const;

const COUNTER_GROUP = {
  groupKey: "fast_track_rework",
  scope: "sub_task",
  maxTriggers: 1,
  onCapReached: CAP_REACHED,
} as const;

/** 状态名、事件名只取主干已有的，fast_track 夹具本身不代表真实快车道规则。 */
export const FAST_TRACK_FIXTURE_RULES: readonly HubTransitionRule[] = [
  {
    ruleId: FT_RULE.ciFailed, layer: "sub_task", tracks: ["fast_track"], fromState: "awaiting_ci",
    triggerEvent: "ci_failed", toState: "rework_required", targetRole: "worker",
    promptTemplateKey: "wake_worker_fix_ci", counterScope: "sub_task", maxTriggerCount: null,
    counterGroup: COUNTER_GROUP, alsoTransitionWorkGroupTo: FT_WG_AFTER_FIRST_HIT, effects: GROUP_EFFECTS_ON_FIRST_HIT,
  },
  {
    ruleId: FT_RULE.verifyRejected, layer: "sub_task", tracks: ["fast_track"], fromState: "awaiting_verification",
    triggerEvent: "verification_rejected", toState: "rework_required", targetRole: "worker",
    promptTemplateKey: "wake_worker_rework", counterScope: "sub_task", maxTriggerCount: null,
    counterGroup: COUNTER_GROUP, alsoTransitionWorkGroupTo: FT_WG_AFTER_FIRST_HIT, effects: GROUP_EFFECTS_ON_FIRST_HIT,
  },
  {
    ruleId: FT_RULE.auditFailed, layer: "sub_task", tracks: ["fast_track"], fromState: "awaiting_merge",
    triggerEvent: "audit_failed_code", toState: "rework_required", targetRole: "worker",
    promptTemplateKey: "wake_worker_audit_rework", counterScope: "sub_task", maxTriggerCount: null,
    counterGroup: COUNTER_GROUP, alsoTransitionWorkGroupTo: FT_WG_AFTER_FIRST_HIT, effects: GROUP_EFFECTS_ON_FIRST_HIT,
  },
  {
    ruleId: FT_RULE.reworkDone, layer: "sub_task", tracks: ["fast_track"], fromState: "rework_required",
    triggerEvent: "worker_completed", toState: "awaiting_ci", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: null,
    effects: [{ kind: "set_desired_action", action: null }],
  },
  {
    ruleId: FT_RULE.ciPassed, layer: "sub_task", tracks: ["fast_track"], fromState: "awaiting_ci",
    triggerEvent: "ci_passed", toState: "awaiting_verification", targetRole: "verifier",
    promptTemplateKey: "wake_verifier_judge", counterScope: "sub_task", maxTriggerCount: null,
    effects: [{ kind: "set_desired_action", action: "inspect_for_merge" }],
  },
  {
    ruleId: FT_RULE.verifyPassed, layer: "sub_task", tracks: ["fast_track"], fromState: "awaiting_verification",
    triggerEvent: "verification_passed", toState: "awaiting_merge", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: null,
    effects: [{ kind: "set_desired_action", action: "execute_rebase_merge" }],
  },
];

export const FT_FIXTURE_RULE_IDS: ReadonlySet<string> = new Set(FAST_TRACK_FIXTURE_RULES.map((r) => r.ruleId));
export const FULL_RULE_IDS: ReadonlySet<string> = new Set(DEFAULT_HUB_RULES.map((r) => r.ruleId));
export const COMBINED_RULES: readonly HubTransitionRule[] = [...DEFAULT_HUB_RULES, ...FAST_TRACK_FIXTURE_RULES];

export const FT = {
  wg: WorkGroupIdSchema.parse("m1:wgsimft"),
  issue: 201,
  worker: AgentIdSchema.parse("m1:simftw1"),
  verifier: AgentIdSchema.parse("m1:simftv1"),
  headSha: "ftsha001",
} as const;

export const FT_WORKER_SLOT = buildRoleSlotKey({
  projectId: SIM_IDS.projectId, workGroupId: FT.wg, issueNumber: FT.issue, role: "worker",
});

const BUSINESS_TABLE_SQL =
  "CREATE TABLE ft_business (rule_id TEXT NOT NULL, subject_key TEXT NOT NULL, work_group_id TEXT, issue_number INTEGER, to_state TEXT NOT NULL, cap_reached INTEGER NOT NULL)";

export interface FastTrackWorld {
  readonly world: HubSimWorld;
  businessRows(): readonly string[];
}

export interface FastTrackWorldOptions {
  readonly rules?: readonly HubTransitionRule[];
  readonly subTaskState?: SubTaskState;
  readonly wgState?: WorkGroupState;
  readonly withFastTrackGroup?: boolean;
}

function addTerminal(world: HubSimWorld, agentId: AgentId): void {
  world.terminals.set(agentId, makeTerminalState(agentId, world.clock.nowMsValue(), "idle"));
}

/**
 * 同时加载 DEFAULT_HUB_RULES（full）和 fast_track 夹具规则；中枢带登记式 `onRuleAppliedInTx` 钩子，
 * 钩子在同一事务里往测试自建的 ft_business 表写一行业务记录（只写业务表，不碰中枢状态列）。
 */
export function createFastTrackWorld(options: FastTrackWorldOptions = {}): FastTrackWorld {
  const holder: { world: HubSimWorld | null } = { world: null };
  const world = new HubSimWorld({
    rules: options.rules ?? COMBINED_RULES,
    onRuleAppliedInTx: (info: HubRuleAppliedEvent): void => {
      holder.world?.db
        .prepare("INSERT INTO ft_business (rule_id, subject_key, work_group_id, issue_number, to_state, cap_reached) VALUES (?, ?, ?, ?, ?, ?)")
        .run(info.rule.ruleId, info.subjectKey, info.workGroupId, info.issueNumber, info.toState, info.capReached ? 1 : 0);
    },
  });
  holder.world = world;
  world.db.exec(BUSINESS_TABLE_SQL);
  if (options.withFastTrackGroup !== false) {
    addTerminal(world, FT.worker);
    addTerminal(world, FT.verifier);
    world.hub.initWorkGroup({
      workGroupId: FT.wg, projectId: SIM_IDS.projectId, issueNumber: 900, track: "fast_track",
      initialState: options.wgState ?? "executing",
    });
    world.hub.initSubTask({
      workGroupId: FT.wg, issueNumber: FT.issue, projectId: SIM_IDS.projectId,
      initialState: options.subTaskState ?? "awaiting_ci", initialHeadSha: FT.headSha,
    });
    world.hub.registerRole({
      agentId: FT.worker, terminalId: world.terminals.get(FT.worker)?.terminalId ?? null,
      projectId: SIM_IDS.projectId, workGroupId: FT.wg, issueNumber: FT.issue, role: "worker",
    });
    world.hub.registerRole({
      agentId: FT.verifier, terminalId: world.terminals.get(FT.verifier)?.terminalId ?? null,
      projectId: SIM_IDS.projectId, workGroupId: FT.wg, issueNumber: FT.issue, role: "verifier",
    });
  }
  return {
    world,
    businessRows: () =>
      world.db
        .prepare("SELECT rule_id, subject_key, to_state, cap_reached FROM ft_business ORDER BY rowid")
        .all()
        .map((row) => `${String(row["rule_id"])}|${String(row["subject_key"])}|${String(row["to_state"])}|${String(row["cap_reached"])}`),
  };
}

export function fireSubTaskEvent(
  world: HubSimWorld,
  triggerEvent: HubTriggerEvent,
  subjectKey: string,
  target: { readonly workGroupId?: WorkGroupId; readonly issueNumber?: number } = {},
): Promise<unknown> {
  return world.hub.handleEvent({
    eventId: `ev:${subjectKey}`, triggerEvent, projectId: SIM_IDS.projectId,
    workGroupId: target.workGroupId ?? FT.wg, issueNumber: target.issueNumber ?? FT.issue,
    layer: "sub_task", subjectKey, payload: { headSha: FT.headSha },
  });
}

/** 从 rework_required 走回指定来源状态所需的事件（走夹具里的 3 条非计数组规则）。 */
export function pathBackTo(state: "awaiting_ci" | "awaiting_verification" | "awaiting_merge"): readonly HubTriggerEvent[] {
  if (state === "awaiting_ci") return ["worker_completed"];
  if (state === "awaiting_verification") return ["worker_completed", "ci_passed"];
  return ["worker_completed", "ci_passed", "verification_passed"];
}

/** 收件箱里某个事件（用 subjectKey 区分）产生的全部消息，不分状态。 */
export function inboxRowsForSubject(world: HubSimWorld, subjectKey: string): readonly { readonly ruleId: string; readonly status: string }[] {
  const statuses = ["pending", "dispatching", "sent", "delivered", "parked", "dropped"] as const;
  return statuses
    .flatMap((status) => world.repo.listInboxByStatus(status))
    .filter((m) => m.lockKey.endsWith(`|${subjectKey}`))
    .map((m) => ({ ruleId: m.ruleId, status: m.status }));
}
