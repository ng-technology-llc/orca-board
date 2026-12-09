import type { HubInboxMessage, HubStoragePort } from "../../adapters/sqlite-hub-types.ts";
import type { ShadowVerificationView } from "./hub-sim-drop-check.ts";
import {
  assertFinalLivenessInvariants,
  checkStepConsistency,
  type ExpectedMatchedEvent,
  type InvariantViolation,
  type SimWakeAudit,
} from "./hub-sim-liveness.ts";
import type { HubCoalescedWakeBatch, HubEntityState, HubTransitionRule } from "./hub-types.ts";

export { assertFinalLivenessInvariants };
export type { ExpectedMatchedEvent, InvariantViolation, SimWakeAudit };

function readEntityVersionForRule(
  repo: HubStoragePort,
  rule: HubTransitionRule,
  batch: HubCoalescedWakeBatch,
): { readonly state: HubEntityState; readonly epoch: number } | null {
  if (rule.layer === "work_group" && batch.workGroupId !== null) {
    const wg = repo.getWorkGroup(batch.workGroupId);
    return wg !== null ? { state: wg.state, epoch: wg.stateEpoch } : null;
  }
  if (rule.layer === "sub_task" && batch.workGroupId !== null && batch.issueNumber !== null) {
    const st = repo.getSubTask(batch.workGroupId, batch.issueNumber);
    return st !== null ? { state: st.state, epoch: st.stateEpoch } : null;
  }
  if (rule.layer === "liaison") {
    const l = repo.getLiaison(batch.projectId);
    return l !== null ? { state: l.state, epoch: l.stateEpoch } : null;
  }
  return null;
}

function auditSingleBatchMessage(params: {
  readonly msg: HubInboxMessage;
  readonly batch: HubCoalescedWakeBatch;
  readonly repo: HubStoragePort;
  readonly rules: readonly HubTransitionRule[];
  readonly readLockKeys: Set<string>;
  readonly violations: InvariantViolation[];
}): void {
  const { msg, batch, repo, rules, readLockKeys, violations } = params;
  if (readLockKeys.has(msg.lockKey)) {
    violations.push({ code: "INV1_DUPLICATE_WAKE", detail: `duplicate wake for already-read lockKey=${msg.lockKey}` });
  }
  const rule = rules.find((r) => r.ruleId === msg.ruleId);
  if (rule === undefined) return;
  const actual = readEntityVersionForRule(repo, rule, batch);
  if (actual === null) return;
  if (actual.state === "halted" || actual.state === "disbanded") {
    violations.push({ code: "INV3_WAKE_OUT_OF_STATE", detail: `woke ${batch.roleSlotKey} for ${rule.ruleId} while entity state=${actual.state}` });
  } else if (rule.toState !== rule.fromState && actual.state !== rule.toState) {
    violations.push({ code: "INV3_STATE_WAKE_MISMATCH", detail: `rule ${rule.ruleId} expected state ${rule.toState}, got ${actual.state}` });
  } else if (rule.toState === rule.fromState && actual.state !== rule.fromState) {
    violations.push({ code: "INV3_WAKE_OUT_OF_STATE", detail: `self-loop rule ${rule.ruleId} expected state ${rule.fromState}, got ${actual.state}` });
  } else if (actual.epoch !== msg.entityStateEpoch) {
    violations.push({
      code: "INV3_WAKE_OUT_OF_STATE",
      detail: `ABA stale wake for ${rule.ruleId}: expected epoch=${String(msg.entityStateEpoch)}, got ${String(actual.epoch)} in state ${actual.state}`,
    });
  }
}

/**
 * Checks INV-1 and INV-3 IMMEDIATELY at the moment `dispatchWake` is invoked.
 */
export function auditWakeImmediately(params: {
  readonly batch: HubCoalescedWakeBatch;
  readonly repo: HubStoragePort;
  readonly rules: readonly HubTransitionRule[];
  readonly isReconciling: boolean;
  readonly readLockKeys: Set<string>;
  readonly violations: InvariantViolation[];
}): void {
  const { batch, repo, rules, isReconciling, readLockKeys, violations } = params;
  if (isReconciling) {
    violations.push({ code: "INV3_WAKE_WHILE_RECONCILING", detail: `woke ${batch.roleSlotKey} while reconciling` });
  }
  const role = repo.getRole(batch.roleSlotKey);
  if (role !== null && (role.trippedReason !== null || role.desiredState !== "running")) {
    violations.push({
      code: "INV3_WAKE_TRIPPED_ROLE",
      detail: `woke stopped/tripped role ${batch.roleSlotKey} (tripped=${String(role.trippedReason)}, desired=${role.desiredState})`,
    });
  }
  const remainingPending = repo.listPendingInboxForSlot(batch.roleSlotKey);
  if (remainingPending.length > 0) {
    violations.push({
      code: "INV1_MULTI_WAKE_ON_IDLE",
      detail: `slot ${batch.roleSlotKey} dispatched ${String(batch.messages.length)} msg(s) while leaving ${String(remainingPending.length)} pending uncoalesced`,
    });
  }
  for (const msg of batch.messages) {
    auditSingleBatchMessage({ msg, batch, repo, rules, readLockKeys, violations });
  }
}

function checkRuleAndGroupCounterCaps(
  repo: HubStoragePort,
  rules: readonly HubTransitionRule[],
  violations: InvariantViolation[],
): void {
  for (const counter of repo.listRuleCounters()) {
    const rule = rules.find((r) => r.ruleId === counter.ruleId);
    if (rule !== undefined && rule.maxTriggerCount !== null && counter.triggerCount > rule.maxTriggerCount) {
      violations.push({ code: "INV5_COUNTER_EXCEEDED_CAP", detail: `rule ${counter.ruleId} scope ${counter.scopeKey} count=${String(counter.triggerCount)} > ${String(rule.maxTriggerCount)}` });
    }
  }
  for (const groupCounter of repo.listCounterGroupCounters()) {
    const rule = rules.find((r) => r.counterGroup?.groupKey === groupCounter.groupKey);
    if (rule?.counterGroup !== undefined && groupCounter.triggerCount > rule.counterGroup.maxTriggers) {
      violations.push({
        code: "INV5_COUNTER_EXCEEDED_CAP",
        detail: `counterGroup ${groupCounter.groupKey} scope ${groupCounter.scopeKey} count=${String(groupCounter.triggerCount)} > ${String(rule.counterGroup.maxTriggers)}`,
      });
    }
  }
}

/**
 * Checks INV-2, INV-3/4/6 consistency, and INV-5 after every simulation command.
 */
export function assertStepInvariants(params: {
  readonly repo: HubStoragePort;
  readonly rules: readonly HubTransitionRule[];
  readonly activeTimerCount: number;
  readonly factProbeCalls: number;
  readonly readLockKeys: ReadonlySet<string>;
  readonly wakeAudit: readonly SimWakeAudit[];
  readonly shadow: ShadowVerificationView;
  readonly violations: InvariantViolation[];
}): void {
  const { repo, rules, activeTimerCount, factProbeCalls, readLockKeys, wakeAudit, shadow, violations } = params;
  if (activeTimerCount > 1) {
    violations.push({ code: "INV2_MULTIPLE_TIMERS", detail: `expected <= 1 active timer, got ${String(activeTimerCount)}` });
  }
  const stuckWakes = wakeAudit.filter((w) => w.triggerEvents.includes("alarm_fact_check_stuck")).length;
  if (stuckWakes > factProbeCalls) {
    violations.push({ code: "INV2_TIMER_DIRECT_WAKE", detail: `stuck wakes (${String(stuckWakes)}) exceeded factProbeCalls (${String(factProbeCalls)})` });
  }
  for (const role of repo.listRoles()) {
    if (role.wakeCount > role.maxWakeCount) {
      violations.push({ code: "INV5_COUNTER_EXCEEDED_CAP", detail: `role ${role.roleSlotKey} wakeCount=${String(role.wakeCount)} > ${String(role.maxWakeCount)}` });
    }
    if (role.bypassTurnCount >= role.maxBypassTurnCount && role.trippedReason === null) {
      violations.push({ code: "INV5_COUNTER_EXCEEDED_CAP", detail: `role ${role.roleSlotKey} bypassTurnCount=${String(role.bypassTurnCount)} >= ${String(role.maxBypassTurnCount)} without trip` });
    }
  }
  checkRuleAndGroupCounterCaps(repo, rules, violations);
  checkStepConsistency({ repo, rules, readLockKeys, wakeAudit, shadow, violations });
  if (violations.length > 0) {
    throw new Error(violations.map((v) => `${v.code}: ${v.detail}`).join("; "));
  }
}
