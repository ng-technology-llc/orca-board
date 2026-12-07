import { randomBytes } from "node:crypto";
import type { ServerLogger } from "../../adapters/logger.ts";
import type { HubStoragePort, StoredHubAlarm, StoredHubRole } from "../../adapters/sqlite-hub-types.ts";
import type { HubFactProbePort, HubRoleRuntimePort } from "./hub-types.ts";

export type ActionOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string; readonly error?: unknown };

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let handle: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((...args) => {
    const reject = args[1];
    handle = setTimeout(() => {
      reject(new Error(`Hub ${label} timed out after ${String(timeoutMs)}ms`));
    }, timeoutMs);
    handle.unref();
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (handle !== undefined) clearTimeout(handle);
  });
}

export function isSimulatedKillError(err: unknown): boolean {
  return err instanceof Error && err.name === "SimulatedProcessKillError";
}

export function computeBackoffIso(nowMs: number, retryCount: number, baseMs: number): string {
  const delay = baseMs * Math.pow(2, Math.max(0, retryCount - 1));
  return new Date(nowMs + Math.min(delay, 60_000)).toISOString();
}

function computeAlarmProbeBackoffIso(
  nowMs: number,
  retryCount: number,
  baseMs: number,
  alarmDurationMs: number,
): string {
  const delay = baseMs * Math.pow(2, Math.max(0, retryCount - 1));
  const capMs = Math.max(baseMs, Math.min(60_000, alarmDurationMs));
  return new Date(nowMs + Math.min(delay, capMs)).toISOString();
}

export function appendActionFailedEvent(params: {
  readonly hubStore: HubStoragePort;
  readonly nowIso: string;
  readonly projectId: StoredHubRole["projectId"];
  readonly workGroupId: StoredHubRole["workGroupId"];
  readonly issueNumber: number | null;
  readonly actionKind: string;
  readonly targetKey: string;
}): void {
  const queueKey = params.workGroupId !== null ? `wg:${params.workGroupId}` : `proj:${params.projectId}`;
  params.hubStore.appendEvent({
    eventId: `af:${params.actionKind}:${params.targetKey}:${randomBytes(6).toString("hex")}`,
    sourceKey: null, queueKey,
    layer: params.workGroupId !== null ? "work_group" : "liaison",
    triggerEvent: "action_failed", projectId: params.projectId,
    workGroupId: params.workGroupId, issueNumber: params.issueNumber,
    subjectKey: params.targetKey,
    payload: { actionKind: params.actionKind, targetKey: params.targetKey },
    createdAt: params.nowIso,
  });
}

export function recordRoleActionRetry(params: {
  readonly hubStore: HubStoragePort;
  readonly role: StoredHubRole;
  readonly actionKind: string;
  readonly maxRetries: number;
  readonly retryBaseMs: number;
  readonly nowDate: Date;
  readonly keepCooldownRetry?: boolean;
}): void {
  const nowIso = params.nowDate.toISOString();
  const emitFailed = params.hubStore.runSyncTx(() => {
    const latest = params.hubStore.getRole(params.role.roleSlotKey);
    if (latest === null) return false;
    const nextCount = latest.actionRetryCount + 1;
    const nextRetryAt =
      nextCount >= params.maxRetries && params.keepCooldownRetry !== true
        ? null
        : computeBackoffIso(params.nowDate.getTime(), nextCount, params.retryBaseMs);
    params.hubStore.upsertRole({
      ...latest, actionRetryCount: nextCount, nextActionRetryAt: nextRetryAt, updatedAt: nowIso,
    });
    return nextCount === params.maxRetries;
  });
  if (emitFailed) {
    appendActionFailedEvent({
      hubStore: params.hubStore, nowIso, projectId: params.role.projectId,
      workGroupId: params.role.workGroupId, issueNumber: params.role.issueNumber,
      actionKind: params.actionKind, targetKey: params.role.roleSlotKey,
    });
  }
}

export async function executeStopRoleAction(params: {
  readonly hubStore: HubStoragePort;
  readonly runtime: HubRoleRuntimePort;
  readonly logger: ServerLogger;
  readonly role: StoredHubRole;
  readonly maxRetries: number;
  readonly retryBaseMs: number;
  readonly now: () => Date;
}): Promise<ActionOutcome> {
  if (params.role.agentId === null) return { ok: false, reason: "missing_agent" };
  try {
    await params.runtime.stopRoleForBreaker({
      roleSlotKey: params.role.roleSlotKey, agentId: params.role.agentId,
      projectId: params.role.projectId, workGroupId: params.role.workGroupId,
      issueNumber: params.role.issueNumber, role: params.role.role,
      reason: params.role.trippedReason ?? "stuck_after_restart",
    });
    const nowIso = params.now().toISOString();
    params.hubStore.runSyncTx(() => {
      const latest = params.hubStore.getRole(params.role.roleSlotKey);
      if (latest !== null) {
        params.hubStore.upsertRole({
          ...latest, confirmedState: "stopped", activeHubTurn: false,
          actionRetryCount: 0, nextActionRetryAt: null, updatedAt: nowIso,
        });
      }
    });
    return { ok: true };
  } catch (err: unknown) {
    if (isSimulatedKillError(err)) throw err;
    params.logger.error("hub_executor_stop_role_failed", { roleSlotKey: params.role.roleSlotKey, error: err });
    recordRoleActionRetry({
      hubStore: params.hubStore, role: params.role, actionKind: "stop_role",
      maxRetries: params.maxRetries, retryBaseMs: params.retryBaseMs, nowDate: params.now(),
    });
    return { ok: false, reason: "stop_role_error", error: err };
  }
}

function alignLiveRoleConfirmedInTx(hubStore: HubStoragePort, roleSlotKey: string, nowIso: string): void {
  hubStore.runSyncTx(() => {
    const latest = hubStore.getRole(roleSlotKey);
    if (latest !== null && latest.desiredState === "running") {
      hubStore.upsertRole({
        ...latest, confirmedState: "running", actionRetryCount: 0, nextActionRetryAt: null, updatedAt: nowIso,
      });
    }
  });
}

export async function executeRespawnRoleAction(params: {
  readonly hubStore: HubStoragePort;
  readonly runtime: HubRoleRuntimePort;
  readonly logger: ServerLogger;
  readonly role: StoredHubRole;
  readonly maxRetries: number;
  readonly retryBaseMs: number;
  readonly now: () => Date;
}): Promise<ActionOutcome> {
  if (params.role.agentId !== null && params.runtime.getAgentRuntimeSnapshot(params.role.agentId) !== null) {
    alignLiveRoleConfirmedInTx(params.hubStore, params.role.roleSlotKey, params.now().toISOString());
    return { ok: true };
  }
  if (params.runtime.respawnLostRole === undefined) {
    if (params.hubStore.listPendingInboxForSlot(params.role.roleSlotKey).length > 0) {
      recordRoleActionRetry({
        hubStore: params.hubStore, role: params.role, actionKind: "respawn_role",
        maxRetries: params.maxRetries, retryBaseMs: params.retryBaseMs, nowDate: params.now(),
      });
    }
    return { ok: false, reason: "no_respawn_handler" };
  }
  try {
    const spawned = await params.runtime.respawnLostRole({
      roleSlotKey: params.role.roleSlotKey, projectId: params.role.projectId,
      workGroupId: params.role.workGroupId, issueNumber: params.role.issueNumber, role: params.role.role,
    });
    if (spawned === null) {
      recordRoleActionRetry({
        hubStore: params.hubStore, role: params.role, actionKind: "respawn_role",
        maxRetries: params.maxRetries, retryBaseMs: params.retryBaseMs, nowDate: params.now(),
      });
      return { ok: false, reason: "respawn_deferred" };
    }
    const nowIso = params.now().toISOString();
    params.hubStore.runSyncTx(() => {
      const latest = params.hubStore.getRole(params.role.roleSlotKey);
      if (latest !== null) {
        params.hubStore.upsertRole({
          ...latest, agentId: spawned.agentId, terminalId: spawned.terminalId,
          confirmedState: "running", lastObservedTurn: spawned.initialTurn ?? 0,
          expectedHubTurns: 0, activeHubTurn: false, actionRetryCount: 0, nextActionRetryAt: null,
          updatedAt: nowIso,
        });
      }
    });
    return { ok: true };
  } catch (err: unknown) {
    if (isSimulatedKillError(err)) throw err;
    params.logger.error("hub_executor_respawn_role_failed", { roleSlotKey: params.role.roleSlotKey, error: err });
    recordRoleActionRetry({
      hubStore: params.hubStore, role: params.role, actionKind: "respawn_role",
      maxRetries: params.maxRetries, retryBaseMs: params.retryBaseMs, nowDate: params.now(),
    });
    return { ok: false, reason: "respawn_role_error", error: err };
  }
}

function recordAlarmProbeFailure(params: {
  readonly hubStore: HubStoragePort;
  readonly alarm: StoredHubAlarm;
  readonly maxRetries: number;
  readonly retryBaseMs: number;
  readonly nowDate: Date;
  readonly abandonOnFailure?: boolean;
}): void {
  const nextCount = params.alarm.probeRetryCount + 1;
  const nextProbeAt =
    params.abandonOnFailure === true && nextCount >= params.maxRetries
      ? null
      : computeAlarmProbeBackoffIso(
          params.nowDate.getTime(),
          nextCount,
          params.retryBaseMs,
          params.alarm.durationMs,
        );
  params.hubStore.recordAlarmProbeRetry(
    params.alarm.alarmKey, params.alarm.generation, nextCount, nextProbeAt, params.nowDate.toISOString(),
  );
  if (nextCount === params.maxRetries) {
    appendActionFailedEvent({
      hubStore: params.hubStore, nowIso: params.nowDate.toISOString(), projectId: params.alarm.projectId,
      workGroupId: params.alarm.workGroupId, issueNumber: params.alarm.issueNumber,
      actionKind: "fact_probe", targetKey: params.alarm.alarmKey,
    });
  }
}

export async function executeAlarmProbeAction(params: {
  readonly hubStore: HubStoragePort;
  readonly factProbe: HubFactProbePort;
  readonly logger: ServerLogger;
  readonly alarm: StoredHubAlarm;
  readonly role: StoredHubRole;
  readonly probeTimeoutMs: number;
  readonly maxRetries: number;
  readonly retryBaseMs: number;
  readonly now: () => Date;
  readonly isStopped: () => boolean;
  readonly isGateOpen: () => boolean;
  readonly getDesiredRound: () => number;
  readonly abandonOnFailure?: boolean;
}): Promise<ActionOutcome> {
  if (params.role.agentId === null) return { ok: false, reason: "missing_agent" };
  const roundBefore = params.getDesiredRound();
  try {
    const facts = await withTimeout(
      params.factProbe.probeAgentFacts({
        roleSlotKey: params.alarm.roleSlotKey, agentId: params.role.agentId,
        terminalId: params.role.terminalId, projectId: params.alarm.projectId,
        workGroupId: params.alarm.workGroupId, issueNumber: params.alarm.issueNumber,
      }),
      params.probeTimeoutMs,
      "alarm fact probe",
    );
    if (params.isStopped() || !params.isGateOpen() || params.getDesiredRound() !== roundBefore) {
      return { ok: false, reason: "reconciling_aborted_probe" };
    }
    const checkedAt = params.now().toISOString();
    const queueKey = params.alarm.workGroupId !== null
      ? `wg:${params.alarm.workGroupId}`
      : `proj:${params.alarm.projectId}`;
    params.hubStore.appendEvent({
      eventId: `afcr:${params.alarm.alarmKey}:g${String(params.alarm.generation)}:${checkedAt}`,
      sourceKey: null, queueKey, layer: params.alarm.layer,
      triggerEvent: "alarm_fact_check_result", projectId: params.alarm.projectId,
      workGroupId: params.alarm.workGroupId, issueNumber: params.alarm.issueNumber,
      subjectKey: params.alarm.alarmKey,
      payload: { alarmKey: params.alarm.alarmKey, generation: params.alarm.generation, checkedAt, facts },
      createdAt: checkedAt,
    });
    return { ok: true };
  } catch (err: unknown) {
    if (isSimulatedKillError(err)) throw err;
    if (params.isStopped()) return { ok: false, reason: "stopped_during_probe", error: err };
    if (!params.isGateOpen() || params.getDesiredRound() !== roundBefore) {
      return { ok: false, reason: "reconciling_aborted_probe", error: err };
    }
    params.logger.error("hub_executor_fact_probe_failed", { alarmKey: params.alarm.alarmKey, error: err });
    recordAlarmProbeFailure({
      hubStore: params.hubStore, alarm: params.alarm, maxRetries: params.maxRetries,
      retryBaseMs: params.retryBaseMs, nowDate: params.now(),
      ...(params.abandonOnFailure === true ? { abandonOnFailure: true } : {}),
    });
    return { ok: false, reason: "fact_probe_error", error: err };
  }
}
