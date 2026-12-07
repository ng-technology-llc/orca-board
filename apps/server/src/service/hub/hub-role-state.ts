import type { HubStoragePort, StoredHubRole } from "../../adapters/sqlite-hub-types.ts";
import { buildRuleScopeKey } from "./hub-wake-rules.ts";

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
