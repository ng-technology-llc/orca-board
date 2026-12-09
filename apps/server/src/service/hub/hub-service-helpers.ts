import { randomBytes } from "node:crypto";
import type { WorkGroupId } from "@orca-board/contract";
import type {
  HubStoragePort,
  StoredHubAlarm,
  StoredHubEvent,
  StoredHubRole,
} from "../../adapters/sqlite-hub-types.ts";
import {
  releaseScopeLockAndPromoteAtomicInTx,
  requestScopeLockAtomicInTx,
  type HubScopeLockRequestInput,
} from "./fast-lane-states/scope-lock-service.ts";
import { rotateRoleSlotGenerationInTx } from "./hub-role-state.ts";
import type {
  HubArmAlarmInput,
  HubEventInput,
  HubHerdrLiveSignal,
  HubLimitsConfig,
  HubRoleRegistrationInput,
  HubRuleEffectHandlers,
} from "./hub-types.ts";
import { buildRoleSlotKey, isRegisteredHubTriggerEvent } from "./hub-wake-rules.ts";

export { requestScopeLockAtomicInTx, type HubScopeLockRequestInput };

export function buildHubEffectHandlers(
  hubStore: HubStoragePort,
  limits: HubLimitsConfig,
  overrides: HubRuleEffectHandlers | undefined,
): HubRuleEffectHandlers {
  return {
    ...overrides,
    rotateRoleSlotInTx:
      overrides?.rotateRoleSlotInTx ??
      ((input) => {
        if (hubStore.getRole(input.roleSlotKey) === null) {
          const timeoutAt = new Date(Date.parse(input.nowIso) + limits.roleTimeoutMs).toISOString();
          hubStore.upsertRole({
            roleSlotKey: input.roleSlotKey, projectId: input.projectId, workGroupId: input.workGroupId,
            issueNumber: input.issueNumber, role: input.role, agentId: null, terminalId: null,
            desiredState: input.desiredState, confirmedState: "stopped", startedAt: input.nowIso, timeoutAt,
            wakeCount: 0, maxWakeCount: limits.maxWakesPerRole, bypassTurnCount: 0,
            maxBypassTurnCount: limits.maxBypassTurnsPerRole, lastObservedTurn: 0, expectedHubTurns: 0,
            activeHubTurn: false, trippedReason: null, trippedAt: null, actionRetryCount: 0,
            nextActionRetryAt: null, updatedAt: input.nowIso,
          });
        }
        const spawnReason =
          input.spawnReason !== undefined && input.spawnReason !== "initial"
            ? input.spawnReason
            : "fresh_generation";
        rotateRoleSlotGenerationInTx({
          hubStore,
          roleSlotKey: input.roleSlotKey,
          spawnReason,
          stopReason: spawnReason,
          desiredState: input.desiredState,
          nowIso: input.nowIso,
        });
      }),
    releaseScopeLockAndPromoteInTx:
      overrides?.releaseScopeLockAndPromoteInTx ??
      ((input) => { releaseScopeLockAndPromoteAtomicInTx(hubStore, input); }),
  };
}

export function upsertRegisteredRole(params: {
  readonly hubStore: HubStoragePort;
  readonly limits: HubLimitsConfig;
  readonly input: HubRoleRegistrationInput;
  readonly nowDate: Date;
}): StoredHubRole {
  const { hubStore, limits, input, nowDate } = params;
  const nowIso = nowDate.toISOString();
  const roleSlotKey = input.roleSlotKey ?? buildRoleSlotKey({
    projectId: input.projectId, workGroupId: input.workGroupId,
    issueNumber: input.issueNumber, role: input.role,
  });
  const existing = hubStore.getRole(roleSlotKey);
  const timeoutMs = input.roleTimeoutMs ?? limits.roleTimeoutMs;
  const wg = input.workGroupId !== null ? hubStore.getWorkGroup(input.workGroupId) : null;
  const wgStopped =
    wg !== null &&
    (wg.state === "disbanded" || wg.state === "halted" || wg.state === "escalated" || wg.state === "stopped_for_owner");
  const keepStopped = (existing !== null && existing.trippedReason !== null) || wgStopped;
  return hubStore.upsertRole({
    roleSlotKey, projectId: input.projectId, workGroupId: input.workGroupId,
    issueNumber: input.issueNumber, role: input.role, agentId: input.agentId,
    terminalId: input.terminalId ?? null,
    desiredState: keepStopped ? "stopped" : "running", confirmedState: "running",
    startedAt: nowIso, timeoutAt: new Date(nowDate.getTime() + timeoutMs).toISOString(),
    wakeCount: existing?.wakeCount ?? 0,
    maxWakeCount: input.maxWakeCount ?? limits.maxWakesPerRole,
    bypassTurnCount: existing?.bypassTurnCount ?? 0,
    maxBypassTurnCount: input.maxBypassTurnCount ?? limits.maxBypassTurnsPerRole,
    lastObservedTurn: input.initialTurn ?? 0, expectedHubTurns: 0, activeHubTurn: false,
    trippedReason: existing?.trippedReason ?? null, trippedAt: existing?.trippedAt ?? null,
    actionRetryCount: 0, nextActionRetryAt: null,
    instanceGeneration: existing?.instanceGeneration ?? 0,
    spawnReason: existing?.spawnReason ?? "initial",
    allowUnisolatedFallback: input.allowUnisolatedFallback ?? existing?.allowUnisolatedFallback ?? false,
    waitingSince: null, waitWarnedAt: null, updatedAt: nowIso,
  });
}

export function applyHerdrSignalToWatermark(
  hubStore: HubStoragePort,
  signal: HubHerdrLiveSignal,
  nowIso: string,
): void {
  const existing = hubStore.getTerminalWatermark(signal.agentId);
  const alive = signal.kind !== "finished" && signal.kind !== "removed";
  const lastTurn = signal.turn ?? existing?.lastTurn ?? 0;
  const status = !alive ? "missing" : (signal.status ?? existing?.status ?? "idle");
  const busy = !alive ? false : (signal.busy ?? existing?.busy ?? (status === "working"));
  const statusChangedAtMs =
    signal.statusChangedAtMs !== undefined ? signal.statusChangedAtMs : (existing?.statusChangedAtMs ?? null);
  hubStore.upsertTerminalWatermark({
    agentId: signal.agentId, terminalId: signal.terminalId ?? existing?.terminalId ?? null,
    status, busy, alive, lastSeq: signal.seq, lastTurn, statusChangedAtMs, updatedAt: nowIso,
  });
}

export function appendResetRoleBreakerEvent(params: {
  readonly hubStore: HubStoragePort;
  readonly roleSlotKey: string;
  readonly extendTimeoutMs?: number;
  readonly resetRuleScopeKeys?: readonly string[];
  readonly nowIso: string;
}): boolean {
  const role = params.hubStore.getRole(params.roleSlotKey);
  if (role === null) return false;
  params.hubStore.appendEvent({
    eventId: `reset:${params.roleSlotKey}:${randomBytes(6).toString("hex")}`, sourceKey: null,
    queueKey: role.workGroupId !== null ? `wg:${role.workGroupId}` : `proj:${role.projectId}`,
    layer: role.workGroupId !== null ? "work_group" : "liaison", triggerEvent: "owner_breaker_reset",
    projectId: role.projectId, workGroupId: role.workGroupId, issueNumber: role.issueNumber,
    subjectKey: params.roleSlotKey,
    payload: {
      roleSlotKey: params.roleSlotKey,
      ...(params.extendTimeoutMs !== undefined ? { extendTimeoutMs: params.extendTimeoutMs } : {}),
      ...(params.resetRuleScopeKeys !== undefined ? { resetRuleScopeKeys: [...params.resetRuleScopeKeys] } : {}),
    },
    createdAt: params.nowIso,
  });
  return true;
}

export function upsertArmedTaskAlarm(params: {
  readonly hubStore: HubStoragePort;
  readonly limits: HubLimitsConfig;
  readonly input: HubArmAlarmInput;
  readonly nowDate: Date;
}): StoredHubAlarm {
  const { hubStore, limits, input, nowDate } = params;
  const nowIso = nowDate.toISOString();
  const durationMs = input.durationMs ?? limits.stuckAlarmMs;
  const layer = input.layer ?? (input.workGroupId === null ? "liaison" : "work_group");
  return hubStore.upsertArmedAlarm({
    alarmKey: input.alarmKey, layer, projectId: input.projectId, workGroupId: input.workGroupId,
    issueNumber: input.issueNumber, roleSlotKey: input.roleSlotKey, armedAt: nowIso,
    dueAt: new Date(nowDate.getTime() + durationMs).toISOString(), durationMs,
    baselineStatusChangedMs: input.baseline?.statusChangedAtMs ?? nowDate.getTime(),
    baselineScreenDigest: input.baseline?.screenDigest ?? null,
    baselineConversationWriteMs: input.baseline?.conversationLastWriteMs ?? null,
    updatedAt: nowIso,
  });
}

export function appendDisbandWorkGroupEvent(
  hubStore: HubStoragePort,
  workGroupId: WorkGroupId,
  nowIso: string,
): boolean {
  const wg = hubStore.getWorkGroup(workGroupId);
  if (wg === null) return false;
  hubStore.appendEvent({
    eventId: `disband:${workGroupId}:${randomBytes(6).toString("hex")}`, sourceKey: null,
    queueKey: `wg:${workGroupId}`, layer: "work_group", triggerEvent: "work_group_disbanded",
    projectId: wg.projectId, workGroupId, issueNumber: wg.issueNumber,
    subjectKey: workGroupId, payload: {}, createdAt: nowIso,
  });
  return true;
}

export function appendIncomingHubEvent(
  hubStore: HubStoragePort,
  event: HubEventInput,
  nowIso: string,
): StoredHubEvent | null {
  if (!isRegisteredHubTriggerEvent(event.triggerEvent)) {
    throw new Error(`Unregistered hub trigger event "${String(event.triggerEvent)}"`);
  }
  const layer = event.layer ?? (event.workGroupId === null ? "liaison" : "work_group");
  const queueKey = event.workGroupId !== null ? `wg:${event.workGroupId}` : `proj:${event.projectId}`;
  return hubStore.appendEvent({
    eventId: event.eventId, sourceKey: event.sourceKey ?? null, queueKey, layer,
    triggerEvent: event.triggerEvent, projectId: event.projectId, workGroupId: event.workGroupId,
    issueNumber: event.issueNumber, subjectKey: event.subjectKey ?? event.eventId,
    payload: event.payload ?? {}, createdAt: nowIso,
  }).event;
}
