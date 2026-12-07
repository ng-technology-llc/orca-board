import type { HubAlert } from "@orca-board/contract";
import type {
  HubStoragePort,
  StoredHubRole,
  StoredTerminalWatermark,
} from "../../../adapters/sqlite-hub-types.ts";
import { appendManagedRoleLostEventInTx, transitionRolePhaseInTx } from "../hub-role-state.ts";
import { createHubAlertId, tripRoleSlotInTx, type SyncStepContext } from "./hub-processor-rules.ts";

function resetSlotAlarmsInTx(
  ctx: SyncStepContext,
  roleSlotKey: string,
  statusChangedAtMs: number | null,
): void {
  const nowMs = Date.parse(ctx.nowIso);
  for (const alarm of ctx.hubStore.listAlarmsForSlot(roleSlotKey)) {
    if (alarm.state === "cancelled") continue;
    ctx.hubStore.updateAlarmStateCas({
      alarmKey: alarm.alarmKey,
      expectedGeneration: alarm.generation,
      nextState: "armed",
      dueAt: new Date(nowMs + alarm.durationMs).toISOString(),
      baselineStatusChangedMs: statusChangedAtMs ?? nowMs,
      nowIso: ctx.nowIso,
    });
  }
}

export function applyTurnAdvanceInTx(
  ctx: SyncStepContext,
  role: StoredHubRole,
  observedTurn: number,
  statusChangedAtMs: number | null,
  resetAlarmsOnAuthorized: boolean,
): StoredHubRole {
  if (observedTurn <= role.lastObservedTurn) return role;
  const turnDelta = observedTurn - role.lastObservedTurn;
  const authorizedUsed = Math.min(turnDelta, role.expectedHubTurns);
  const bypassAdded = turnDelta - authorizedUsed;
  const nextBypassTotal = role.bypassTurnCount + bypassAdded;
  let updated = ctx.hubStore.upsertRole({
    ...role,
    lastObservedTurn: observedTurn,
    expectedHubTurns: role.expectedHubTurns - authorizedUsed,
    activeHubTurn: bypassAdded > 0 ? false : (authorizedUsed > 0 ? true : role.activeHubTurn),
    bypassTurnCount: nextBypassTotal,
    updatedAt: ctx.nowIso,
  });
  if (bypassAdded > 0) {
    const warnAlert: HubAlert = {
      alertId: createHubAlertId(),
      kind: "bypass_turns_detected",
      severity: "warning",
      projectId: updated.projectId,
      workGroupId: updated.workGroupId,
      issueNumber: updated.issueNumber,
      agentId: updated.agentId,
      createdAt: ctx.nowIso,
      resolvedAt: null,
      params: { role: updated.role, bypassTurnCount: nextBypassTotal, maxBypassTurnCount: updated.maxBypassTurnCount },
    };
    ctx.hubStore.saveHubAlert(warnAlert);
    ctx.emittedAlerts.push(warnAlert);
    if (ctx.testSabotage?.skipCircuitBreaker !== true && updated.trippedReason === null && nextBypassTotal >= updated.maxBypassTurnCount) {
      updated = tripRoleSlotInTx(ctx, {
        roleSlotKey: updated.roleSlotKey, projectId: updated.projectId, workGroupId: updated.workGroupId,
        issueNumber: updated.issueNumber, role: updated.role, reason: "bypass_turn_limit",
        count: nextBypassTotal, limit: updated.maxBypassTurnCount,
      });
    }
  } else if (resetAlarmsOnAuthorized && authorizedUsed > 0 && updated.trippedReason === null) {
    resetSlotAlarmsInTx(ctx, updated.roleSlotKey, statusChangedAtMs);
  }
  return updated;
}

function handleLostWatermarkInTx(
  ctx: SyncStepContext,
  role: StoredHubRole,
  wm: StoredTerminalWatermark,
): void {
  const nextConfirmed = role.desiredState === "running" ? "lost" : "stopped";
  const updatedRole = transitionRolePhaseInTx({
    hubStore: ctx.hubStore, role, confirmedState: nextConfirmed, activeHubTurn: false, nowIso: ctx.nowIso,
  });
  ctx.hubStore.cancelAlarmsForSlot(role.roleSlotKey, ctx.nowIso);
  if (role.desiredState === "running" && role.confirmedState !== "lost") {
    appendManagedRoleLostEventInTx({
      hubStore: ctx.hubStore, role: updatedRole,
      dedupKey: `seq:${String(wm.lastSeq)}`, nowIso: ctx.nowIso,
    });
  }
}

function handleAliveWatermarkInTx(
  ctx: SyncStepContext,
  role: StoredHubRole,
  wm: StoredTerminalWatermark,
): void {
  const confirmed = role.desiredState === "running" && role.confirmedState !== "running"
    ? transitionRolePhaseInTx({ hubStore: ctx.hubStore, role, confirmedState: "running", nowIso: ctx.nowIso })
    : role;
  const afterTurn = applyTurnAdvanceInTx(ctx, confirmed, wm.lastTurn, wm.statusChangedAtMs, wm.status === "working");
  if (wm.status === "waiting") {
    ctx.hubStore.pauseArmedAlarmsForSlot(afterTurn.roleSlotKey, ctx.nowIso);
    return;
  }
  if (wm.status === "working" && afterTurn.trippedReason === null && (afterTurn.expectedHubTurns > 0 || afterTurn.activeHubTurn)) {
    resetSlotAlarmsInTx(ctx, afterTurn.roleSlotKey, wm.statusChangedAtMs);
    return;
  }
  const idleDone =
    (wm.status === "idle" || wm.status === "new_reply") &&
    afterTurn.activeHubTurn &&
    afterTurn.expectedHubTurns === 0;
  if (idleDone) {
    ctx.hubStore.upsertRole({ ...afterTurn, activeHubTurn: false, updatedAt: ctx.nowIso });
  }
}

function processSingleWatermarkInTx(
  ctx: SyncStepContext,
  wm: StoredTerminalWatermark,
): void {
  const role = ctx.hubStore.getRoleByAgentId(wm.agentId);
  if (role !== null) {
    if (!wm.alive || wm.status === "error") handleLostWatermarkInTx(ctx, role, wm);
    else handleAliveWatermarkInTx(ctx, role, wm);
  }
  ctx.hubStore.markWatermarkProcessed(wm.agentId, wm.lastSeq, wm.lastTurn);
}

export function processUnprocessedWatermarksSync(
  hubStore: HubStoragePort,
  ctxFactory: () => SyncStepContext,
): number {
  let count = 0;
  for (const wm of hubStore.listUnprocessedWatermarks()) {
    hubStore.runSyncTx(() => {
      processSingleWatermarkInTx(ctxFactory(), wm);
    });
    count += 1;
  }
  return count;
}
