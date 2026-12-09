import type {
  HubRoleDesiredState,
  HubRoleSpawnReason,
  HubRuleLayer,
  HubStoragePort,
  StoredHubRole,
} from "../../adapters/sqlite-hub-types.ts";
import { buildRuleScopeKey } from "./hub-wake-rules.ts";

function resolveAlarmLayerForRole(hubStore: HubStoragePort, role: StoredHubRole): HubRuleLayer {
  if (role.workGroupId === null) return "liaison";
  if (role.issueNumber !== null && hubStore.getSubTask(role.workGroupId, role.issueNumber) !== null) {
    return "sub_task";
  }
  return "work_group";
}

/**
 * Ensures an active running role slot has an armed stuck alarm within the same
 * synchronous transaction that writes back `agent_id` or commits reconnect
 * baseline (ADR 0023 §1, #259 2②).
 */
export function ensureSlotStuckAlarmInTx(params: {
  readonly hubStore: HubStoragePort;
  readonly role: StoredHubRole;
  readonly stuckAlarmMs: number;
  readonly nowDate: Date;
}): void {
  const { hubStore, role, stuckAlarmMs, nowDate } = params;
  if (hubStore.listAlarmsForSlot(role.roleSlotKey).some((a) => a.state === "armed")) return;
  const nowIso = nowDate.toISOString();
  const nowMs = nowDate.getTime();
  hubStore.upsertArmedAlarm({
    alarmKey: `slot:${role.roleSlotKey}:stuck`,
    layer: resolveAlarmLayerForRole(hubStore, role),
    projectId: role.projectId,
    workGroupId: role.workGroupId,
    issueNumber: role.issueNumber,
    roleSlotKey: role.roleSlotKey,
    armedAt: nowIso,
    dueAt: new Date(nowMs + stuckAlarmMs).toISOString(),
    durationMs: stuckAlarmMs,
    baselineStatusChangedMs: nowMs,
    baselineScreenDigest: null,
    baselineConversationWriteMs: null,
    updatedAt: nowIso,
  });
}

export function appendManagedRoleLostEventInTx(params: {
  readonly hubStore: HubStoragePort;
  readonly role: StoredHubRole;
  readonly dedupKey: string;
  readonly nowIso: string;
}): void {
  const { hubStore, role, dedupKey, nowIso } = params;
  const eventId = `lost:${role.roleSlotKey}:${dedupKey}`;
  hubStore.appendEvent({
    eventId, sourceKey: eventId,
    queueKey: role.workGroupId !== null ? `wg:${role.workGroupId}` : `proj:${role.projectId}`,
    layer: role.workGroupId !== null ? "work_group" : "liaison",
    triggerEvent: "managed_role_lost", projectId: role.projectId,
    workGroupId: role.workGroupId, issueNumber: role.issueNumber,
    subjectKey: role.roleSlotKey,
    payload: { roleSlotKey: role.roleSlotKey, agentId: role.agentId },
    createdAt: nowIso,
  });
}

export function defaultResetScopesForRole(role: StoredHubRole): readonly string[] {
  const base = { projectId: role.projectId, workGroupId: role.workGroupId, issueNumber: role.issueNumber, targetRole: role.role };
  const scopes = [buildRuleScopeKey({ scope: "role_slot", ...base })];
  if (role.workGroupId !== null) {
    scopes.push(buildRuleScopeKey({ scope: "work_group", ...base }));
    if (role.issueNumber !== null) scopes.push(buildRuleScopeKey({ scope: "sub_task", ...base }));
  } else {
    scopes.push(buildRuleScopeKey({ scope: "project", ...base }));
  }
  return scopes;
}

/**
 * Transitions a role slot's desired/confirmed lifecycle phase in a single place.
 * Resets action retry counters whenever the phase changes (or forceResetRetries is true),
 * while preserving the active phase's retry counter when staying in the same phase.
 */
export function transitionRolePhaseInTx(params: {
  readonly hubStore: HubStoragePort;
  readonly role: StoredHubRole;
  readonly desiredState?: StoredHubRole["desiredState"];
  readonly confirmedState?: StoredHubRole["confirmedState"];
  readonly activeHubTurn?: boolean;
  readonly trippedReason?: StoredHubRole["trippedReason"];
  readonly trippedAt?: string | null;
  readonly forceResetRetries?: boolean;
  readonly nowIso: string;
}): StoredHubRole {
  const nextDesired = params.desiredState ?? params.role.desiredState;
  const rawConfirmed = params.confirmedState ?? params.role.confirmedState;
  const nextConfirmed = nextDesired === "stopped" && rawConfirmed === "lost" ? "stopped" : rawConfirmed;
  const resetRetries =
    nextDesired !== params.role.desiredState ||
    nextConfirmed !== params.role.confirmedState ||
    params.forceResetRetries === true;
  return params.hubStore.upsertRole({
    ...params.role, desiredState: nextDesired, confirmedState: nextConfirmed,
    ...(params.activeHubTurn !== undefined ? { activeHubTurn: params.activeHubTurn } : {}),
    ...(params.trippedReason !== undefined ? { trippedReason: params.trippedReason } : {}),
    ...(params.trippedAt !== undefined ? { trippedAt: params.trippedAt } : {}),
    actionRetryCount: resetRetries ? 0 : params.role.actionRetryCount,
    nextActionRetryAt: resetRetries ? null : params.role.nextActionRetryAt,
    updatedAt: params.nowIso,
  });
}

export function confirmWakeDeliveredInTx(params: {
  readonly hubStore: HubStoragePort;
  readonly roleSlotKey: string;
  readonly wakeId: string;
  readonly nowDate: Date;
}): number {
  const nowIso = params.nowDate.toISOString();
  const nowMs = params.nowDate.getTime();
  return params.hubStore.runSyncTx(() => {
    const delivered = params.hubStore.markInboxDeliveredByWakeId(params.wakeId, nowIso);
    const latest = params.hubStore.getRole(params.roleSlotKey);
    if (latest !== null) {
      params.hubStore.upsertRole({
        ...latest,
        activeHubTurn: latest.expectedHubTurns > 0 ? true : latest.activeHubTurn,
        actionRetryCount: 0,
        nextActionRetryAt: null,
        updatedAt: nowIso,
      });
    }
    for (const alarm of params.hubStore.listAlarmsForSlot(params.roleSlotKey)) {
      if (alarm.state === "cancelled") continue;
      params.hubStore.updateAlarmStateCas({
        alarmKey: alarm.alarmKey, expectedGeneration: alarm.generation, nextState: "armed",
        dueAt: new Date(nowMs + alarm.durationMs).toISOString(),
        baselineStatusChangedMs: nowMs, nowIso,
      });
    }
    return delivered;
  });
}

export type RoleGenerationSpawnReason = Exclude<HubRoleSpawnReason, "initial">;

/**
 * Atomically retires the current role instance of a slot into
 * `hub_retiring_role_instances`, clears `agent_id`/`terminal_id`, increments
 * `instance_generation`, and sets the new `spawn_reason` (ADR 0023 §1).
 * Must be called inside `hubStore.runSyncTx(...)`.
 */
export function rotateRoleSlotGenerationInTx(params: {
  readonly hubStore: HubStoragePort;
  readonly roleSlotKey: string;
  readonly spawnReason: RoleGenerationSpawnReason;
  readonly stopReason: string;
  readonly nowIso: string;
  readonly desiredState?: HubRoleDesiredState;
  readonly roleInstanceId?: string | null;
}): StoredHubRole {
  const existing = params.hubStore.getRole(params.roleSlotKey);
  if (existing === null) {
    throw new Error(`Cannot rotate unknown role slot: ${params.roleSlotKey}`);
  }
  if (existing.agentId !== null) {
    const roleInstanceId =
      params.roleInstanceId ??
      params.hubStore.findRoleInstanceIdByAgentId(existing.agentId) ??
      `legacy:${existing.agentId}`;
    params.hubStore.insertRetiringRoleInstance({
      roleInstanceId,
      agentId: existing.agentId,
      terminalId: existing.terminalId,
      roleSlotKey: existing.roleSlotKey,
      workGroupId: existing.workGroupId,
      stopReason: params.stopReason,
      stopCompleted: false,
      tokenSyncDone: false,
      retryCount: 0,
      nextRetryAt: null,
      createdAt: params.nowIso,
      updatedAt: params.nowIso,
    });
  }
  params.hubStore.cancelAlarmsForSlot(existing.roleSlotKey, params.nowIso);
  return params.hubStore.upsertRole({
    ...existing,
    agentId: null,
    terminalId: null,
    desiredState: params.desiredState ?? "running",
    confirmedState: "stopped",
    instanceGeneration: existing.instanceGeneration + 1,
    spawnReason: params.spawnReason,
    lastObservedTurn: 0,
    expectedHubTurns: 0,
    activeHubTurn: false,
    actionRetryCount: 0,
    nextActionRetryAt: null,
    waitingSince: null,
    waitWarnedAt: null,
    updatedAt: params.nowIso,
  });
}
