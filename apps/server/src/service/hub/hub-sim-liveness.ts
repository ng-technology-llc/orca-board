import type { AgentId } from "@orca-board/contract";
import type { HubInboxMessage, HubStoragePort, StoredHubRole } from "../../adapters/sqlite-hub-types.ts";
import {
  checkAllDroppedMessagesValid,
  checkFiredAlarmsConsistency,
  checkHubMatchesShadowState,
  isLegitimatelyDroppedAtVersion,
  type ExpectedMatchedEvent,
  type InvariantViolation,
  type ShadowVerificationView,
  type SimWakeAudit,
} from "./hub-sim-drop-check.ts";
import type { FakeTerminalState } from "./hub-sim-env.ts";
import type { HubTransitionRule } from "./hub-types.ts";

export type { ExpectedMatchedEvent, InvariantViolation, SimWakeAudit };

function isSendableTerminal(term: FakeTerminalState | undefined): boolean {
  return term !== undefined && term.alive && !term.busy && (term.status === "idle" || term.status === "new_reply");
}

function isEntityHaltedOrDisbanded(repo: HubStoragePort, role: StoredHubRole): boolean {
  if (role.workGroupId !== null) {
    const wg = repo.getWorkGroup(role.workGroupId);
    return wg?.state === "halted" || wg?.state === "disbanded";
  }
  return repo.getLiaison(role.projectId)?.state === "halted";
}

function checkDeliveredReads(
  repo: HubStoragePort,
  readLockKeys: ReadonlySet<string>,
  violations: InvariantViolation[],
): void {
  for (const msg of repo.listInboxByStatus("delivered")) {
    if (!readLockKeys.has(msg.lockKey)) {
      violations.push({ code: "INV4_EVENT_UNSETTLED", detail: `delivered inbox msg ${msg.messageId} (lock=${msg.lockKey}) was NEVER read by fake terminal` });
    }
  }
}

function checkHaltAndParkedConsistency(repo: HubStoragePort, violations: InvariantViolation[]): void {
  const roles = repo.listRoles();
  for (const wg of repo.listWorkGroups()) {
    const explicitEscalationHalt =
      wg.haltedReason === "fast_track_escalated" || wg.haltedReason === "step7_escalate_owner";
    if (wg.state === "halted" && !explicitEscalationHalt && !roles.some((r) => r.workGroupId === wg.workGroupId && r.trippedReason !== null)) {
      violations.push({ code: "INV3_STATE_WAKE_MISMATCH", detail: `work_group ${wg.workGroupId} stayed halted with 0 tripped roles` });
    }
  }
  for (const msg of repo.listInboxByStatus("parked")) {
    const role = repo.getRole(msg.roleSlotKey);
    const wg = msg.workGroupId !== null ? repo.getWorkGroup(msg.workGroupId) : null;
    const wgHalted = wg?.state === "halted" || wg?.state === "disbanded";
    if (!wgHalted && role !== null && role.trippedReason === null) {
      violations.push({ code: "INV3_STATE_WAKE_MISMATCH", detail: `non-tripped role ${msg.roleSlotKey} still has parked msg ${msg.messageId}` });
    }
  }
}

export function checkStepConsistency(params: {
  readonly repo: HubStoragePort;
  readonly rules: readonly HubTransitionRule[];
  readonly readLockKeys: ReadonlySet<string>;
  readonly wakeAudit: readonly SimWakeAudit[];
  readonly shadow: ShadowVerificationView;
  readonly violations: InvariantViolation[];
}): void {
  checkDeliveredReads(params.repo, params.readLockKeys, params.violations);
  checkAllDroppedMessagesValid({ repo: params.repo, rules: params.rules, shadow: params.shadow, violations: params.violations });
  checkHubMatchesShadowState({ repo: params.repo, shadow: params.shadow, violations: params.violations });
  const pendingEvents = params.repo.listEventsByStatus("pending");
  if (!pendingEvents.some((e) => e.triggerEvent === "owner_breaker_reset")) {
    checkHaltAndParkedConsistency(params.repo, params.violations);
  }
  if (!pendingEvents.some((e) => e.triggerEvent === "alarm_fact_check_result")) {
    checkFiredAlarmsConsistency({
      repo: params.repo, rules: params.rules, wakeAudit: params.wakeAudit,
      shadow: params.shadow, violations: params.violations,
    });
  }
}

function checkEventQueueLiveness(repo: HubStoragePort, violations: InvariantViolation[]): void {
  for (const ev of repo.listEventsByStatus("pending")) {
    const wg = ev.workGroupId !== null ? repo.getWorkGroup(ev.workGroupId) : null;
    const liaison = ev.workGroupId === null ? repo.getLiaison(ev.projectId) : null;
    const paused = wg !== null
      ? (wg.queueHalted || wg.state === "halted")
      : (liaison !== null && (liaison.queueHalted || liaison.state === "halted"));
    if (!paused) {
      violations.push({ code: "INV4_EVENT_UNSETTLED", detail: `pending event ${ev.eventId} in non-halted queue ${ev.queueKey}` });
    }
  }
  if (repo.listEventsByStatus("halted").length > 0 && repo.listHubAlerts().length === 0) {
    violations.push({ code: "INV4_EVENT_UNSETTLED", detail: "halted event present with 0 alerts in hub_alerts" });
  }
}

function checkActiveRoleDrained(
  repo: HubStoragePort,
  role: StoredHubRole,
  inFlightCount: number,
  terminals: ReadonlyMap<AgentId, FakeTerminalState>,
  violations: InvariantViolation[],
): void {
  const pendingCount = repo.listPendingInboxForSlot(role.roleSlotKey).length;
  if (role.confirmedState !== "running") {
    violations.push({
      code: "INV7_SLOT_LIVELOCK",
      detail: `active role ${role.roleSlotKey} stuck at confirmed=${role.confirmedState} (pending=${String(pendingCount)}, inFlight=${String(inFlightCount)}) after faults cleared`,
    });
    return;
  }
  if (inFlightCount > 0) {
    violations.push({
      code: "INV7_SLOT_LIVELOCK",
      detail: `active role ${role.roleSlotKey} still has ${String(inFlightCount)} unsettled in-flight wake(s) after faults cleared`,
    });
  }
  const term = role.agentId !== null ? terminals.get(role.agentId) : undefined;
  if ((pendingCount > 0 || inFlightCount > 0) && isSendableTerminal(term)) {
    violations.push({
      code: "INV3_STATE_WAKE_MISMATCH",
      detail: `alive idle non-tripped role ${role.roleSlotKey} still has ${String(pendingCount)} pending and ${String(inFlightCount)} in-flight message(s)`,
    });
  }
}

function checkSendableRolesDrained(
  repo: HubStoragePort,
  terminals: ReadonlyMap<AgentId, FakeTerminalState>,
  violations: InvariantViolation[],
): void {
  const inFlight = repo.listDispatchingInbox();
  for (const role of repo.listRoles()) {
    if (role.desiredState === "stopped") {
      if (role.agentId !== null && role.confirmedState !== "stopped") {
        violations.push({
          code: "INV7_SLOT_LIVELOCK",
          detail: `stopped role ${role.roleSlotKey} (agent=${role.agentId}) failed to converge to confirmed=stopped (got ${role.confirmedState})`,
        });
      }
      continue;
    }
    if (isEntityHaltedOrDisbanded(repo, role) || role.trippedReason !== null) continue;
    const slotInFlight = inFlight.filter((m) => m.roleSlotKey === role.roleSlotKey).length;
    checkActiveRoleDrained(repo, role, slotInFlight, terminals, violations);
  }
}

function isRuleAtTriggerCap(
  repo: HubStoragePort,
  rules: readonly HubTransitionRule[],
  exp: ExpectedMatchedEvent,
): boolean {
  const rule = rules.find((r) => r.ruleId === exp.ruleId);
  return rule !== undefined && rule.maxTriggerCount !== null && repo.getRuleTriggerCount(exp.scopeKey, rule.ruleId) >= rule.maxTriggerCount;
}

function verifySingleExpectedEvent(params: {
  readonly exp: ExpectedMatchedEvent;
  readonly repo: HubStoragePort;
  readonly rules: readonly HubTransitionRule[];
  readonly terminals: ReadonlyMap<AgentId, FakeTerminalState>;
  readonly readLockKeys: ReadonlySet<string>;
  readonly queuedLocks: ReadonlySet<string>;
  readonly droppedByLockKey: ReadonlyMap<string, HubInboxMessage>;
  readonly shadow: ShadowVerificationView;
  readonly violations: InvariantViolation[];
}): void {
  const { exp, repo, rules, terminals, readLockKeys, queuedLocks, droppedByLockKey, shadow, violations } = params;
  const droppedMsg = droppedByLockKey.get(exp.lockKey);
  if (droppedMsg !== undefined) {
    const verdict = isLegitimatelyDroppedAtVersion({ msg: droppedMsg, rules, shadow });
    if (!verdict.ok) {
      violations.push({ code: "INV4_EVENT_UNSETTLED", detail: `event ${exp.eventId} (lock=${exp.lockKey}) dropped invalidly: ${verdict.reason}` });
    }
    return;
  }
  const blocked = shadow.isWorkGroupBlockedInShadow(exp.workGroupId) ||
    shadow.isRoleTrippedInShadow(exp.roleSlotKey, exp.workGroupId, exp.projectId);
  if (blocked) return;
  if (!repo.hasWakeLock(exp.lockKey)) {
    if (!isRuleAtTriggerCap(repo, rules, exp)) {
      violations.push({ code: "INV4_EVENT_UNSETTLED", detail: `committed event ${exp.eventId} (rule=${exp.ruleId}) vanished without wake lock or breaker trip` });
    }
    return;
  }
  if (readLockKeys.has(exp.lockKey)) return;
  const role = repo.getRole(exp.roleSlotKey);
  const term = role !== null && role.agentId !== null ? terminals.get(role.agentId) : undefined;
  if (isSendableTerminal(term) || !queuedLocks.has(exp.lockKey)) {
    violations.push({ code: "INV4_EVENT_UNSETTLED", detail: `event ${exp.eventId} (lock=${exp.lockKey}) was never externally read by fake terminal` });
  }
}

function checkExpectedEventsLiveness(params: {
  readonly repo: HubStoragePort;
  readonly rules: readonly HubTransitionRule[];
  readonly terminals: ReadonlyMap<AgentId, FakeTerminalState>;
  readonly readLockKeys: ReadonlySet<string>;
  readonly shadow: ShadowVerificationView;
  readonly expectedEvents: readonly ExpectedMatchedEvent[];
  readonly violations: InvariantViolation[];
}): void {
  const queuedLocks = new Set<string>([
    ...params.repo.listInboxByStatus("pending").map((m) => m.lockKey),
    ...params.repo.listInboxByStatus("parked").map((m) => m.lockKey),
    ...params.repo.listDispatchingInbox().map((m) => m.lockKey),
  ]);
  const droppedByLockKey = new Map<string, HubInboxMessage>(
    params.repo.listInboxByStatus("dropped").map((m) => [m.lockKey, m]),
  );
  for (const exp of params.expectedEvents) {
    verifySingleExpectedEvent({ ...params, exp, queuedLocks, droppedByLockKey });
  }
}

function checkArmedAlarmsOverdue(
  repo: HubStoragePort,
  terminals: ReadonlyMap<AgentId, FakeTerminalState>,
  nowMs: number,
  violations: InvariantViolation[],
): void {
  for (const alarm of repo.listArmedAlarms()) {
    const role = repo.getRole(alarm.roleSlotKey);
    const term = role !== null && role.agentId !== null ? terminals.get(role.agentId) : undefined;
    const unchanged = term !== undefined && term.alive && term.status === "working" &&
      term.statusChangedAtMs <= nowMs - alarm.durationMs &&
      term.conversationLastWriteMs <= nowMs - alarm.durationMs &&
      (alarm.baselineScreenDigest === null || term.screenDigest === alarm.baselineScreenDigest);
    if (Date.parse(alarm.dueAt) <= nowMs && unchanged) {
      violations.push({ code: "INV6_STUCK_AI_UNDETECTED", detail: `stuck working role ${alarm.roleSlotKey} (alarm ${alarm.alarmKey}) remained undetected past dueAt=${alarm.dueAt}` });
    }
  }
}

/**
 * Checks INV-3 liveness, INV-4 external delivery liveness, and INV-6 stuck detection after faults clear.
 */
export function assertFinalLivenessInvariants(params: {
  readonly repo: HubStoragePort;
  readonly rules: readonly HubTransitionRule[];
  readonly terminals: ReadonlyMap<AgentId, FakeTerminalState>;
  readonly readLockKeys: ReadonlySet<string>;
  readonly wakeAudit: readonly SimWakeAudit[];
  readonly shadow: ShadowVerificationView;
  readonly expectedEvents: readonly ExpectedMatchedEvent[];
  readonly nowMs: number;
  readonly violations: InvariantViolation[];
}): void {
  checkEventQueueLiveness(params.repo, params.violations);
  checkDeliveredReads(params.repo, params.readLockKeys, params.violations);
  checkAllDroppedMessagesValid({ repo: params.repo, rules: params.rules, shadow: params.shadow, violations: params.violations });
  checkHubMatchesShadowState({ repo: params.repo, shadow: params.shadow, violations: params.violations });
  checkHaltAndParkedConsistency(params.repo, params.violations);
  checkSendableRolesDrained(params.repo, params.terminals, params.violations);
  checkExpectedEventsLiveness({
    repo: params.repo, rules: params.rules, terminals: params.terminals,
    readLockKeys: params.readLockKeys, shadow: params.shadow,
    expectedEvents: params.expectedEvents, violations: params.violations,
  });
  checkFiredAlarmsConsistency({
    repo: params.repo, rules: params.rules, wakeAudit: params.wakeAudit,
    shadow: params.shadow, violations: params.violations,
  });
  checkArmedAlarmsOverdue(params.repo, params.terminals, params.nowMs, params.violations);
  if (params.violations.length > 0) {
    throw new Error(params.violations.map((v) => `${v.code}: ${v.detail}`).join("; "));
  }
}
