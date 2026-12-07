import type { AgentId, HubTriggerEvent, RoleKind, WorkGroupId, WorkGroupState } from "@orca-board/contract";
import type { HubStoragePort, StoredHubAlarm, StoredHubRole } from "../../adapters/sqlite-hub-types.ts";
import type { FakeTerminalState } from "./hub-sim-env.ts";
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
  readonly workGroupId: WorkGroupId;
  readonly scopeKey: string;
  readonly lockKey: string;
  readonly roleSlotKey: string;
  readonly ruleId: string;
}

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
    if (wg.state === "halted" && !roles.some((r) => r.workGroupId === wg.workGroupId && r.trippedReason !== null)) {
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

function isFiredAlarmHandled(
  repo: HubStoragePort,
  alarm: StoredHubAlarm,
  wakeAudit: readonly SimWakeAudit[],
  queuedLocks: ReadonlySet<string>,
): boolean {
  const suffix = `|${alarm.alarmKey}:${alarm.dueAt}`;
  if (wakeAudit.some((w) => w.lockKeys.some((k) => k.endsWith(suffix)))) return true;
  if ([...queuedLocks].some((k) => k.endsWith(suffix))) return true;
  const role = repo.getRole(alarm.roleSlotKey);
  if (role?.trippedReason !== null) return true;
  const wg = alarm.workGroupId !== null ? repo.getWorkGroup(alarm.workGroupId) : null;
  return wg?.state === "halted" || wg?.state === "disbanded" || wg?.queueHalted === true;
}

function checkFiredAlarmsConsistency(
  repo: HubStoragePort,
  wakeAudit: readonly SimWakeAudit[],
  violations: InvariantViolation[],
): void {
  const queuedLocks = new Set<string>([
    ...repo.listInboxByStatus("pending").map((m) => m.lockKey),
    ...repo.listInboxByStatus("parked").map((m) => m.lockKey),
    ...repo.listDispatchingInbox().map((m) => m.lockKey),
  ]);
  for (const alarm of repo.listAllAlarms()) {
    if (alarm.state === "fired" && !isFiredAlarmHandled(repo, alarm, wakeAudit, queuedLocks)) {
      violations.push({ code: "INV6_STUCK_AI_UNDETECTED", detail: `fired alarm ${alarm.alarmKey}@${alarm.dueAt} produced neither diagnostician wake nor breaker trip` });
    }
  }
}

export function checkStepConsistency(params: {
  readonly repo: HubStoragePort;
  readonly readLockKeys: ReadonlySet<string>;
  readonly wakeAudit: readonly SimWakeAudit[];
  readonly violations: InvariantViolation[];
}): void {
  checkDeliveredReads(params.repo, params.readLockKeys, params.violations);
  const pendingEvents = params.repo.listEventsByStatus("pending");
  if (!pendingEvents.some((e) => e.triggerEvent === "owner_breaker_reset")) {
    checkHaltAndParkedConsistency(params.repo, params.violations);
  }
  if (!pendingEvents.some((e) => e.triggerEvent === "alarm_fact_check_result")) {
    checkFiredAlarmsConsistency(params.repo, params.wakeAudit, params.violations);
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

function checkExpectedEventsLiveness(params: {
  readonly repo: HubStoragePort;
  readonly rules: readonly HubTransitionRule[];
  readonly terminals: ReadonlyMap<AgentId, FakeTerminalState>;
  readonly readLockKeys: ReadonlySet<string>;
  readonly expectedEvents: readonly ExpectedMatchedEvent[];
  readonly violations: InvariantViolation[];
}): void {
  const { repo, rules, terminals, readLockKeys, expectedEvents, violations } = params;
  const queuedLocks = new Set<string>([
    ...repo.listInboxByStatus("pending").map((m) => m.lockKey),
    ...repo.listInboxByStatus("parked").map((m) => m.lockKey),
    ...repo.listDispatchingInbox().map((m) => m.lockKey),
  ]);
  for (const exp of expectedEvents) {
    const wg = repo.getWorkGroup(exp.workGroupId);
    const role = repo.getRole(exp.roleSlotKey);
    const blocked = wg?.queueHalted === true || wg?.state === "halted" || wg?.state === "disbanded" || role?.trippedReason !== null;
    if (blocked) continue;
    if (!repo.hasWakeLock(exp.lockKey)) {
      if (!isRuleAtTriggerCap(repo, rules, exp)) {
        violations.push({ code: "INV4_EVENT_UNSETTLED", detail: `committed event ${exp.eventId} (rule=${exp.ruleId}) vanished without wake lock or breaker trip` });
      }
      continue;
    }
    if (readLockKeys.has(exp.lockKey)) continue;
    const term = role.agentId !== null ? terminals.get(role.agentId) : undefined;
    if (isSendableTerminal(term) || !queuedLocks.has(exp.lockKey)) {
      violations.push({ code: "INV4_EVENT_UNSETTLED", detail: `event ${exp.eventId} (lock=${exp.lockKey}) was never externally read by fake terminal` });
    }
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
  readonly expectedEvents: readonly ExpectedMatchedEvent[];
  readonly nowMs: number;
  readonly violations: InvariantViolation[];
}): void {
  checkEventQueueLiveness(params.repo, params.violations);
  checkDeliveredReads(params.repo, params.readLockKeys, params.violations);
  checkHaltAndParkedConsistency(params.repo, params.violations);
  checkSendableRolesDrained(params.repo, params.terminals, params.violations);
  checkExpectedEventsLiveness({
    repo: params.repo, rules: params.rules, terminals: params.terminals,
    readLockKeys: params.readLockKeys, expectedEvents: params.expectedEvents, violations: params.violations,
  });
  checkFiredAlarmsConsistency(params.repo, params.wakeAudit, params.violations);
  checkArmedAlarmsOverdue(params.repo, params.terminals, params.nowMs, params.violations);
  if (params.violations.length > 0) {
    throw new Error(params.violations.map((v) => `${v.code}: ${v.detail}`).join("; "));
  }
}
