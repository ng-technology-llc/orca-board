import { ProjectIdSchema, type HubAlert } from "@orca-board/contract";
import type { ServerLogger } from "../../../adapters/logger.ts";
import type {
  HubStoragePort,
  StoredHubRole,
  StoredRetiringRoleInstance,
} from "../../../adapters/sqlite-hub-types.ts";
import {
  isSimulatedKillError,
  recordRoleActionRetry,
  type ActionOutcome,
} from "../hub-executor-actions.ts";
import { ensureSlotStuckAlarmInTx } from "../hub-role-state.ts";
import type { HubRespawnRoleResult, HubRoleRuntimePort } from "../hub-types.ts";
import { recordPermanentRespawnFailureInTx, recordRoleSlotWaitingInTx } from "./role-slot-wait.ts";

const RETIRING_RETRY_CAP_MS = 30_000;
const FALLBACK_PROJECT_ID = ProjectIdSchema.parse("repo:0000000000000000");

function computeRetiringBackoffIso(nowMs: number, retryCount: number, baseMs: number): string {
  const delay = baseMs * Math.pow(2, Math.max(0, retryCount - 1));
  return new Date(nowMs + Math.min(delay, RETIRING_RETRY_CAP_MS)).toISOString();
}

function wakeWaitingSlotAfterRetireStopInTx(
  hubStore: HubStoragePort,
  roleSlotKey: string,
  nowIso: string,
): void {
  if (hubStore.listPendingRetiringRoleInstances(roleSlotKey).length > 0) return;
  const slot = hubStore.getRole(roleSlotKey);
  if (slot === null || slot.desiredState !== "running" || slot.nextActionRetryAt === null) return;
  hubStore.upsertRole({ ...slot, nextActionRetryAt: null, updatedAt: nowIso });
}

async function executeRetiringStopAction(params: {
  readonly hubStore: HubStoragePort;
  readonly runtime: HubRoleRuntimePort;
  readonly logger: ServerLogger;
  readonly retiring: StoredRetiringRoleInstance;
  readonly retryBaseMs: number;
  readonly now: () => Date;
}): Promise<void> {
  const { hubStore, runtime, logger, retiring, retryBaseMs, now } = params;
  if (retiring.agentId === null) {
    const nowIso = now().toISOString();
    hubStore.runSyncTx(() => {
      hubStore.markRetiringStopCompleted(retiring.roleInstanceId, nowIso);
      wakeWaitingSlotAfterRetireStopInTx(hubStore, retiring.roleSlotKey, nowIso);
    });
    return;
  }
  const slot = hubStore.getRole(retiring.roleSlotKey);
  try {
    await runtime.stopRoleForBreaker({
      roleSlotKey: retiring.roleSlotKey,
      agentId: retiring.agentId,
      projectId: slot?.projectId ?? FALLBACK_PROJECT_ID,
      workGroupId: retiring.workGroupId,
      issueNumber: slot?.issueNumber ?? null,
      role: slot?.role ?? "worker",
      reason: "stuck_after_restart",
    });
    const nowIso = now().toISOString();
    hubStore.runSyncTx(() => {
      hubStore.markRetiringStopCompleted(retiring.roleInstanceId, nowIso);
      wakeWaitingSlotAfterRetireStopInTx(hubStore, retiring.roleSlotKey, nowIso);
    });
  } catch (err: unknown) {
    if (isSimulatedKillError(err)) throw err;
    logger.warn("hub_executor_retiring_stop_failed", {
      roleInstanceId: retiring.roleInstanceId,
      roleSlotKey: retiring.roleSlotKey,
      error: err,
    });
    const nowDate = now();
    const nextRetryAt = computeRetiringBackoffIso(nowDate.getTime(), retiring.retryCount + 1, retryBaseMs);
    hubStore.recordRetiringStopRetry(retiring.roleInstanceId, retiring.retryCount + 1, nextRetryAt, nowDate.toISOString());
  }
}

export async function runDueRetiringStops(params: {
  readonly hubStore: HubStoragePort;
  readonly runtime: HubRoleRuntimePort;
  readonly logger: ServerLogger;
  readonly inFlightRetiring: Set<string>;
  readonly retryBaseMs: number;
  readonly now: () => Date;
  readonly trackTask: <T>(promise: Promise<T>) => Promise<T>;
}): Promise<void> {
  const nowMs = params.now().getTime();
  const candidates = params.hubStore
    .listPendingRetiringRoleInstances()
    .filter((r) => !params.inFlightRetiring.has(r.roleInstanceId) && (r.nextRetryAt === null || Date.parse(r.nextRetryAt) <= nowMs));
  if (candidates.length === 0) return;
  const settled = await Promise.allSettled(
    candidates.map((retiring) =>
      params.trackTask((async () => {
        params.inFlightRetiring.add(retiring.roleInstanceId);
        try {
          await executeRetiringStopAction({
            hubStore: params.hubStore, runtime: params.runtime, logger: params.logger,
            retiring, retryBaseMs: params.retryBaseMs, now: params.now,
          });
        } finally {
          params.inFlightRetiring.delete(retiring.roleInstanceId);
        }
      })()),
    ),
  );
  for (const res of settled) {
    if (res.status === "rejected" && isSimulatedKillError(res.reason)) throw res.reason;
  }
}

export interface ExecuteRespawnRoleParams {
  readonly hubStore: HubStoragePort;
  readonly runtime: HubRoleRuntimePort;
  readonly logger: ServerLogger;
  readonly role: StoredHubRole;
  readonly maxRetries: number;
  readonly retryBaseMs: number;
  readonly stuckAlarmMs: number;
  readonly concurrencyWaitWarnMs?: number;
  readonly onPermanentRespawnFailureInTx?: (params: {
    readonly roleSlotKey: string;
    readonly maxRetries: number;
    readonly nowIso: string;
  }) => void;
  readonly pushAlerts?: (alerts: readonly HubAlert[]) => void;
  readonly now: () => Date;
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

function applyRespawnOutcome(params: ExecuteRespawnRoleParams, res: HubRespawnRoleResult): ActionOutcome {
  if (res.kind === "deferred_concurrency") {
    const wait = recordRoleSlotWaitingInTx({
      hubStore: params.hubStore, role: params.role, reason: "deferred_concurrency",
      warnMs: params.concurrencyWaitWarnMs, stuckAlarmMs: params.stuckAlarmMs,
      retryBaseMs: params.retryBaseMs, nowDate: params.now(),
    });
    if (wait.emittedAlerts.length > 0) params.pushAlerts?.(wait.emittedAlerts);
    return { ok: false, reason: "deferred_concurrency" };
  }
  if (res.kind === "permanent_failure") {
    params.logger.error("hub_executor_respawn_permanent_failure", {
      roleSlotKey: params.role.roleSlotKey, code: res.code, reason: res.reason,
    });
    const failureInput = {
      roleSlotKey: params.role.roleSlotKey,
      maxRetries: params.maxRetries,
      nowIso: params.now().toISOString(),
    };
    if (params.onPermanentRespawnFailureInTx !== undefined) {
      params.onPermanentRespawnFailureInTx(failureInput);
    } else {
      recordPermanentRespawnFailureInTx({ hubStore: params.hubStore, ...failureInput });
    }
    return { ok: false, reason: `permanent_failure:${res.code}` };
  }
  if (res.kind === "transient_error") {
    params.logger.warn("hub_executor_respawn_transient_error", {
      roleSlotKey: params.role.roleSlotKey, reason: res.reason,
    });
    recordRoleActionRetry({
      hubStore: params.hubStore, role: params.role, actionKind: "respawn_role",
      maxRetries: params.maxRetries, retryBaseMs: params.retryBaseMs, nowDate: params.now(),
    });
    return { ok: false, reason: "transient_error" };
  }
  const nowDate = params.now();
  const nowIso = nowDate.toISOString();
  params.hubStore.runSyncTx(() => {
    const latest = params.hubStore.getRole(params.role.roleSlotKey);
    if (latest === null) return;
    const saved = params.hubStore.upsertRole({
      ...latest, agentId: res.agentId, terminalId: res.terminalId,
      confirmedState: "running", lastObservedTurn: res.initialTurn ?? 0,
      expectedHubTurns: 0, activeHubTurn: false, actionRetryCount: 0, nextActionRetryAt: null,
      waitingSince: null, waitWarnedAt: null, updatedAt: nowIso,
    });
    ensureSlotStuckAlarmInTx({ hubStore: params.hubStore, role: saved, stuckAlarmMs: params.stuckAlarmMs, nowDate });
  });
  return { ok: true };
}

export async function executeRespawnRoleAction(params: ExecuteRespawnRoleParams): Promise<ActionOutcome> {
  if (params.hubStore.listPendingRetiringRoleInstances(params.role.roleSlotKey).length > 0) {
    const wait = recordRoleSlotWaitingInTx({
      hubStore: params.hubStore, role: params.role, reason: "retiring_stop_pending",
      warnMs: params.concurrencyWaitWarnMs, stuckAlarmMs: params.stuckAlarmMs,
      retryBaseMs: params.retryBaseMs, nowDate: params.now(),
    });
    if (wait.emittedAlerts.length > 0) params.pushAlerts?.(wait.emittedAlerts);
    return { ok: false, reason: "retiring_stop_pending" };
  }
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
    const res = await params.runtime.respawnLostRole({
      roleSlotKey: params.role.roleSlotKey, projectId: params.role.projectId,
      workGroupId: params.role.workGroupId, issueNumber: params.role.issueNumber, role: params.role.role,
      spawnReason: params.role.spawnReason, allowUnisolatedFallback: params.role.allowUnisolatedFallback,
      instanceGeneration: params.role.instanceGeneration,
    });
    return applyRespawnOutcome(params, res);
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
