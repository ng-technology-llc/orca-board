import type {
  AgentId,
  HubTriggerEvent,
  ProjectId,
  RoleKind,
  WorkGroupId,
  WorkGroupState,
} from "@orca-board/contract";
import type {
  HubInboxMessage,
  HubStoragePort,
  StoredHubAlarm,
} from "../../adapters/sqlite-hub-types.ts";
import {
  shadowSubTaskKey,
  type ShadowEntityVersion,
  type SimDropAudit,
  type SimDropRecord,
  type SimShadowSnapshot,
} from "./hub-sim-shadow-helpers.ts";
import type { HubTransitionRule } from "./hub-types.ts";

export interface InvariantViolation {
  readonly code:
    | "INV1_DUPLICATE_WAKE"
    | "INV1_MULTI_WAKE_ON_IDLE"
    | "INV2_TIMER_DIRECT_WAKE"
    | "INV2_MULTIPLE_TIMERS"
    | "INV3_WAKE_WHILE_RECONCILING"
    | "INV3_WAKE_OUT_OF_STATE"
    | "INV3_WAKE_TRIPPED_ROLE"
    | "INV3_STATE_WAKE_MISMATCH"
    | "INV4_EVENT_UNSETTLED"
    | "INV5_COUNTER_EXCEEDED_CAP"
    | "INV6_STUCK_AI_UNDETECTED"
    | "INV7_SLOT_LIVELOCK";
  readonly detail: string;
}

export interface SimWakeAudit {
  readonly atMs: number;
  readonly wakeId: string;
  readonly roleSlotKey: string;
  readonly targetAgentId: AgentId;
  readonly role: RoleKind;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly wgStateAtWake: WorkGroupState | null;
  readonly whileReconciling: boolean;
  readonly ruleIds: readonly string[];
  readonly triggerEvents: readonly HubTriggerEvent[];
  readonly lockKeys: readonly string[];
}

export interface ExpectedMatchedEvent {
  readonly eventId: string;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId;
  readonly scopeKey: string;
  readonly lockKey: string;
  readonly roleSlotKey: string;
  readonly ruleId: string;
}

export interface ShadowVerificationView {
  readonly dbDropByLockKey: ReadonlyMap<string, SimDropRecord>;
  readonly dropAuditByLockKey: ReadonlyMap<string, SimDropAudit>;
  getVersion(version: number): SimShadowSnapshot | undefined;
  getLatestSnapshot(): SimShadowSnapshot;
  isWorkGroupBlockedInShadow(workGroupId: WorkGroupId): boolean;
  isRoleTrippedInShadow(roleSlotKey: string, workGroupId: WorkGroupId | null, projectId: ProjectId): boolean;
}

function readSnapshotEntityVersion(
  snap: SimShadowSnapshot,
  rule: HubTransitionRule,
  msg: HubInboxMessage,
): ShadowEntityVersion<string> | undefined {
  if (rule.layer === "work_group" && msg.workGroupId !== null) return snap.workGroups.get(msg.workGroupId);
  if (rule.layer === "sub_task" && msg.workGroupId !== null && msg.issueNumber !== null) {
    return snap.subTasks.get(shadowSubTaskKey(msg.workGroupId, msg.issueNumber));
  }
  return rule.layer === "liaison" ? snap.liaisons.get(msg.projectId) : undefined;
}

function checkWorkGroupDropAtVersion(
  snap: SimShadowSnapshot,
  workGroupId: WorkGroupId | null,
  version: number,
): { readonly ok: boolean; readonly reason: string } | null {
  if (workGroupId === null) return null;
  const wg = snap.workGroups.get(workGroupId);
  if (
    wg === undefined ||
    wg.state === "disbanded" ||
    wg.state === "completed" ||
    wg.state === "escalated" ||
    wg.state === "stopped_for_owner"
  ) {
    return { ok: true, reason: `work_group ${workGroupId} was ${String(wg?.state)} at shadow v${String(version)}` };
  }
  if (wg.state === "halted") {
    return { ok: false, reason: `work_group ${workGroupId} was halted at shadow v${String(version)} (must park, not drop)` };
  }
  return null;
}

function checkDropCommitBinding(
  msg: HubInboxMessage,
  shadow: ShadowVerificationView,
): { readonly ok: true; readonly shadowVersion: number } | { readonly ok: false; readonly reason: string } {
  const rec = shadow.dbDropByLockKey.get(msg.lockKey);
  if (rec === undefined) return { ok: false, reason: "dropped message has no bound shadow version at commit" };
  const opAudit = shadow.dropAuditByLockKey.get(msg.lockKey);
  if (opAudit === undefined) {
    if (!rec.killedAtCommit) {
      return {
        ok: false,
        reason: `dropped at non-SIGKILL commit #${String(rec.commitSeq)} (shadow v${String(rec.shadowVersion)}) without hub_inbox_message_dropped operation log`,
      };
    }
    return { ok: true, shadowVersion: rec.shadowVersion };
  }
  if (opAudit.dropReason !== msg.dropReason || opAudit.droppedAt !== msg.droppedAt) {
    return {
      ok: false,
      reason: `drop operation log (${opAudit.dropReason}@${opAudit.droppedAt}) did not match DB row (${String(msg.dropReason)}@${String(msg.droppedAt)})`,
    };
  }
  return { ok: true, shadowVersion: rec.shadowVersion };
}

export function isLegitimatelyDroppedAtVersion(params: {
  readonly msg: HubInboxMessage | undefined;
  readonly rules: readonly HubTransitionRule[];
  readonly shadow: ShadowVerificationView;
}): { readonly ok: boolean; readonly reason: string } {
  const { msg, rules, shadow } = params;
  if (msg === undefined || msg.status !== "dropped") return { ok: false, reason: "not dropped in hub_inbox_messages" };
  if (msg.dropReason === null || msg.droppedAt === null) {
    return { ok: false, reason: "dropped message missing drop_reason or dropped_at audit fields" };
  }
  const binding = checkDropCommitBinding(msg, shadow);
  if (!binding.ok) return binding;
  const snap = shadow.getVersion(binding.shadowVersion);
  if (snap === undefined) return { ok: false, reason: `missing immutable shadow snapshot v${String(binding.shadowVersion)}` };
  const rule = rules.find((r) => r.ruleId === msg.ruleId);
  if (rule === undefined) return { ok: true, reason: "rule removed" };

  const parentVerdict = checkWorkGroupDropAtVersion(snap, msg.workGroupId, binding.shadowVersion);
  if (parentVerdict !== null) return parentVerdict;
  const entity = readSnapshotEntityVersion(snap, rule, msg);
  if (entity === undefined) return { ok: true, reason: `entity missing at shadow v${String(binding.shadowVersion)}` };
  if (entity.state === "halted") {
    return { ok: false, reason: `entity was halted at shadow v${String(binding.shadowVersion)} (must park, not drop)` };
  }
  if (entity.state === rule.toState && entity.epoch === msg.entityStateEpoch) {
    return {
      ok: false,
      reason: `illegally dropped at shadow v${String(binding.shadowVersion)} while entity was still in allowed state ${entity.state}@${String(entity.epoch)} (rule ${rule.ruleId})`,
    };
  }
  return {
    ok: true,
    reason: `entity was ${entity.state}@${String(entity.epoch)} !== ${rule.toState}@${String(msg.entityStateEpoch)} at shadow v${String(binding.shadowVersion)}`,
  };
}

export function checkAllDroppedMessagesValid(params: {
  readonly repo: HubStoragePort;
  readonly rules: readonly HubTransitionRule[];
  readonly shadow: ShadowVerificationView;
  readonly violations: InvariantViolation[];
}): void {
  for (const msg of params.repo.listInboxByStatus("dropped")) {
    const verdict = isLegitimatelyDroppedAtVersion({ msg, rules: params.rules, shadow: params.shadow });
    if (verdict.ok) continue;
    const code = msg.triggerEvent === "alarm_fact_check_stuck" ? "INV6_STUCK_AI_UNDETECTED" : "INV4_EVENT_UNSETTLED";
    params.violations.push({ code, detail: `dropped msg ${msg.messageId} (lock=${msg.lockKey}) invalid: ${verdict.reason}` });
  }
}

function checkSubTasksAgainstShadow(
  repo: HubStoragePort,
  workGroupId: WorkGroupId,
  snap: SimShadowSnapshot,
  violations: InvariantViolation[],
): void {
  for (const st of repo.listSubTasks(workGroupId)) {
    const expSt = snap.subTasks.get(shadowSubTaskKey(st.workGroupId, st.issueNumber));
    if (expSt !== undefined && (st.state !== expSt.state || st.stateEpoch !== expSt.epoch || st.desiredAction !== expSt.desiredAction)) {
      violations.push({
        code: "INV3_STATE_WAKE_MISMATCH",
        detail: `sub_task ${st.workGroupId}:${String(st.issueNumber)} diverged from shadow model (hub=${st.state}@${String(st.stateEpoch)}/${String(st.desiredAction)}, shadow=${expSt.state}@${String(expSt.epoch)}/${String(expSt.desiredAction)})`,
      });
    }
  }
}

export function checkHubMatchesShadowState(params: {
  readonly repo: HubStoragePort;
  readonly shadow: ShadowVerificationView;
  readonly violations: InvariantViolation[];
}): void {
  const snap = params.shadow.getLatestSnapshot();
  for (const wg of params.repo.listWorkGroups()) {
    const expected = snap.workGroups.get(wg.workGroupId);
    if (expected !== undefined && (wg.state !== expected.state || wg.stateEpoch !== expected.epoch)) {
      params.violations.push({
        code: "INV3_STATE_WAKE_MISMATCH",
        detail: `work_group ${wg.workGroupId} diverged from shadow model (hub=${wg.state}@${String(wg.stateEpoch)}, shadow=${expected.state}@${String(expected.epoch)})`,
      });
    }
    checkSubTasksAgainstShadow(params.repo, wg.workGroupId, snap, params.violations);
  }
  for (const [projectId, expL] of snap.liaisons) {
    const l = params.repo.getLiaison(projectId);
    if (l !== null && (l.state !== expL.state || l.stateEpoch !== expL.epoch)) {
      params.violations.push({
        code: "INV3_STATE_WAKE_MISMATCH",
        detail: `liaison ${projectId} diverged from shadow model (hub=${l.state}@${String(l.stateEpoch)}, shadow=${expL.state}@${String(expL.epoch)})`,
      });
    }
  }
}

function isWorkGroupNonBreakerTerminalWithAlert(
  repo: HubStoragePort,
  workGroupId: WorkGroupId,
): boolean {
  const wg = repo.getWorkGroup(workGroupId);
  if (wg === null || (wg.state !== "stopped_for_owner" && wg.state !== "escalated")) return false;
  return repo.listHubAlerts({ workGroupId }).length > 0;
}

function isFiredAlarmHandled(params: {
  readonly repo: HubStoragePort;
  readonly rules: readonly HubTransitionRule[];
  readonly alarm: StoredHubAlarm;
  readonly wakeAudit: readonly SimWakeAudit[];
  readonly queuedLocks: ReadonlySet<string>;
  readonly droppedByLockKey: ReadonlyMap<string, HubInboxMessage>;
  readonly shadow: ShadowVerificationView;
}): { readonly handled: boolean; readonly detail?: string } {
  const { repo, rules, alarm, wakeAudit, queuedLocks, droppedByLockKey, shadow } = params;
  const suffix = `|${alarm.alarmKey}:${alarm.dueAt}`;
  for (const [lockKey, msg] of droppedByLockKey) {
    if (!lockKey.endsWith(suffix)) continue;
    const verdict = isLegitimatelyDroppedAtVersion({ msg, rules, shadow });
    return verdict.ok ? { handled: true } : { handled: false, detail: verdict.reason };
  }
  if (wakeAudit.some((w) => w.lockKeys.some((k) => k.endsWith(suffix)))) return { handled: true };
  if ([...queuedLocks].some((k) => k.endsWith(suffix))) return { handled: true };
  if (shadow.isRoleTrippedInShadow(alarm.roleSlotKey, alarm.workGroupId, alarm.projectId)) return { handled: true };
  if (alarm.workGroupId !== null && shadow.isWorkGroupBlockedInShadow(alarm.workGroupId)) return { handled: true };
  if (alarm.workGroupId !== null && isWorkGroupNonBreakerTerminalWithAlert(repo, alarm.workGroupId)) {
    return { handled: true };
  }
  return { handled: false };
}

export function checkFiredAlarmsConsistency(params: {
  readonly repo: HubStoragePort;
  readonly rules: readonly HubTransitionRule[];
  readonly wakeAudit: readonly SimWakeAudit[];
  readonly shadow: ShadowVerificationView;
  readonly violations: InvariantViolation[];
}): void {
  const { repo, rules, wakeAudit, shadow, violations } = params;
  const queuedLocks = new Set<string>([
    ...repo.listInboxByStatus("pending").map((m) => m.lockKey),
    ...repo.listInboxByStatus("parked").map((m) => m.lockKey),
    ...repo.listDispatchingInbox().map((m) => m.lockKey),
  ]);
  const droppedByLockKey = new Map<string, HubInboxMessage>(repo.listInboxByStatus("dropped").map((m) => [m.lockKey, m]));
  for (const alarm of repo.listAllAlarms()) {
    if (alarm.state !== "fired") continue;
    const res = isFiredAlarmHandled({ repo, rules, alarm, wakeAudit, queuedLocks, droppedByLockKey, shadow });
    if (!res.handled) {
      const extra = res.detail !== undefined ? ` (${res.detail})` : "";
      violations.push({
        code: "INV6_STUCK_AI_UNDETECTED",
        detail: `fired alarm ${alarm.alarmKey}@${alarm.dueAt} produced neither diagnostician wake nor breaker trip${extra}`,
      });
    }
  }
}
