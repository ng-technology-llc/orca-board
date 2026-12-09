import { randomBytes } from "node:crypto";
import { HubAlertIdSchema, HubAlertSchema, type HubAlert } from "@orca-board/contract";
import type { HubRuleLayer, HubStoragePort, StoredHubRole } from "../../../adapters/sqlite-hub-types.ts";

const DEFAULT_CONCURRENCY_WAIT_WARN_MS = 10 * 60_000;
const WAIT_COOLDOWN_CAP_MS = 30_000;

export type RoleSlotWaitReason = "deferred_concurrency" | "retiring_stop_pending";

function computeNextWaitCheckIso(params: {
  readonly nowMs: number;
  readonly waitingSinceMs: number;
  readonly warnMs: number;
  readonly stuckMs: number;
  readonly retryBaseMs: number;
  readonly warned: boolean;
}): string {
  const baseCooldown = Math.min(WAIT_COOLDOWN_CAP_MS, Math.max(params.retryBaseMs * 5, 5_000));
  let targetMs = params.nowMs + baseCooldown;
  const warnAtMs = params.waitingSinceMs + params.warnMs;
  if (!params.warned && warnAtMs > params.nowMs && warnAtMs < targetMs) {
    targetMs = warnAtMs;
  }
  const stuckAtMs = params.waitingSinceMs + params.stuckMs;
  if (stuckAtMs > params.nowMs && stuckAtMs < targetMs) {
    targetMs = stuckAtMs;
  }
  return new Date(targetMs).toISOString();
}

function hasExistingWaitAlert(hubStore: HubStoragePort, role: StoredHubRole): boolean {
  const alerts = hubStore.listHubAlerts({
    projectId: role.projectId,
    ...(role.workGroupId !== null ? { workGroupId: role.workGroupId } : {}),
    unresolvedOnly: true,
  });
  return alerts.some(
    (a) =>
      a.kind === "concurrency_wait_prolonged" &&
      a.workGroupId === role.workGroupId &&
      a.issueNumber === role.issueNumber &&
      a.params.role === role.role,
  );
}

function resolveWaitStuckLayer(hubStore: HubStoragePort, role: StoredHubRole): HubRuleLayer {
  if (role.workGroupId === null) return "liaison";
  if (role.issueNumber !== null && hubStore.getSubTask(role.workGroupId, role.issueNumber) !== null) {
    return "sub_task";
  }
  return "work_group";
}

function appendWaitStuckEventInTx(params: {
  readonly hubStore: HubStoragePort;
  readonly role: StoredHubRole;
  readonly waitingSince: string;
  readonly reason: RoleSlotWaitReason;
  readonly waitedMs: number;
  readonly nowIso: string;
}): void {
  const { hubStore, role, waitingSince, reason, waitedMs, nowIso } = params;
  const eventId = `wait-stuck:${role.roleSlotKey}:${waitingSince}`;
  const queueKey = role.workGroupId !== null ? `wg:${role.workGroupId}` : `proj:${role.projectId}`;
  hubStore.appendEvent({
    eventId,
    sourceKey: eventId,
    queueKey,
    layer: resolveWaitStuckLayer(hubStore, role),
    triggerEvent: "alarm_fact_check_stuck",
    projectId: role.projectId,
    workGroupId: role.workGroupId,
    issueNumber: role.issueNumber,
    subjectKey: `${role.roleSlotKey}:wait:${waitingSince}`,
    payload: {
      stuckRoleSlotKey: role.roleSlotKey,
      reason,
      waitingSince,
      waitedMs,
      checkedAt: nowIso,
      verdict: "suspected_stuck",
    },
    createdAt: nowIso,
  });
}

function maybeEmitWaitAlertInTx(params: {
  readonly hubStore: HubStoragePort;
  readonly role: StoredHubRole;
  readonly reason: RoleSlotWaitReason;
  readonly waitedMs: number;
  readonly warnMs: number;
  readonly nowIso: string;
}): { readonly waitWarnedAt: string | null; readonly alert: HubAlert | null } {
  const { hubStore, role, reason, waitedMs, warnMs, nowIso } = params;
  if (waitedMs < warnMs || role.waitWarnedAt !== null) {
    return { waitWarnedAt: role.waitWarnedAt, alert: null };
  }
  if (hasExistingWaitAlert(hubStore, role)) {
    return { waitWarnedAt: nowIso, alert: null };
  }
  const alert: HubAlert = HubAlertSchema.parse({
    alertId: HubAlertIdSchema.parse(`alt:${randomBytes(9).toString("hex")}`),
    kind: "concurrency_wait_prolonged",
    severity: "warning",
    projectId: role.projectId,
    workGroupId: role.workGroupId,
    issueNumber: role.issueNumber,
    agentId: null,
    createdAt: nowIso,
    resolvedAt: null,
    params: { role: role.role, reason, waitedMs },
  });
  hubStore.saveHubAlert(alert);
  return { waitWarnedAt: nowIso, alert };
}

/**
 * Records cooldown waiting without incrementing `actionRetryCount` or emitting
 * `action_failed`. Emits at most one `concurrency_wait_prolonged` alert once
 * wait time reaches `concurrencyWaitWarnMs`, and escalates via
 * `alarm_fact_check_stuck` once wait time reaches `stuckAlarmMs` (ADR 0023 §1).
 */
export function recordRoleSlotWaitingInTx(params: {
  readonly hubStore: HubStoragePort;
  readonly role: StoredHubRole;
  readonly reason: RoleSlotWaitReason;
  readonly warnMs: number | undefined;
  readonly stuckAlarmMs: number;
  readonly retryBaseMs: number;
  readonly nowDate: Date;
}): { readonly emittedAlerts: readonly HubAlert[]; readonly appendedStuckEvent: boolean } {
  const nowIso = params.nowDate.toISOString();
  const nowMs = params.nowDate.getTime();
  const warnMs = params.warnMs ?? DEFAULT_CONCURRENCY_WAIT_WARN_MS;
  const emittedAlerts: HubAlert[] = [];
  let appendedStuckEvent = false;

  params.hubStore.runSyncTx(() => {
    const latest = params.hubStore.getRole(params.role.roleSlotKey);
    if (latest === null || latest.desiredState !== "running") return;
    const waitingSince = latest.waitingSince ?? nowIso;
    const waitingSinceMs = Date.parse(waitingSince);
    const waitedMs = Math.max(0, nowMs - waitingSinceMs);

    const { waitWarnedAt, alert } = maybeEmitWaitAlertInTx({
      hubStore: params.hubStore, role: latest, reason: params.reason, waitedMs, warnMs, nowIso,
    });
    if (alert !== null) emittedAlerts.push(alert);

    if (waitedMs >= params.stuckAlarmMs) {
      appendWaitStuckEventInTx({
        hubStore: params.hubStore, role: latest, waitingSince, reason: params.reason, waitedMs, nowIso,
      });
      appendedStuckEvent = true;
    }

    const nextActionRetryAt = computeNextWaitCheckIso({
      nowMs, waitingSinceMs, warnMs, stuckMs: params.stuckAlarmMs,
      retryBaseMs: params.retryBaseMs, warned: waitWarnedAt !== null,
    });
    params.hubStore.upsertRole({
      ...latest, actionRetryCount: 0, nextActionRetryAt, waitingSince, waitWarnedAt, updatedAt: nowIso,
    });
  });

  return { emittedAlerts, appendedStuckEvent };
}

/**
 * Stops retrying a slot after a deterministic configuration hard error
 * (`permanent_failure`). Future sub-ticket 3c will transition the entity to
 * `stopped_for_owner`; in #259 we stop retries immediately on the slot.
 */
export function recordPermanentRespawnFailureInTx(params: {
  readonly hubStore: HubStoragePort;
  readonly roleSlotKey: string;
  readonly maxRetries: number;
  readonly nowIso: string;
}): void {
  params.hubStore.runSyncTx(() => {
    const latest = params.hubStore.getRole(params.roleSlotKey);
    if (latest === null) return;
    params.hubStore.upsertRole({
      ...latest,
      desiredState: "stopped",
      confirmedState: "stopped",
      actionRetryCount: params.maxRetries,
      nextActionRetryAt: null,
      waitingSince: null,
      waitWarnedAt: null,
      updatedAt: params.nowIso,
    });
  });
}
