import type { HubStoragePort, StoredHubRole } from "../../adapters/sqlite-hub-types.ts";
import type { HubHerdrLiveSignal, HubLimitsConfig, HubRoleRegistrationInput } from "./hub-types.ts";
import { buildRoleSlotKey } from "./hub-wake-rules.ts";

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
  const keepStopped = existing !== null && existing.trippedReason !== null;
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
    actionRetryCount: 0, nextActionRetryAt: null, updatedAt: nowIso,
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
  const turnAdvancedWithoutStatus =
    alive && signal.kind === "turn" && signal.status === undefined && lastTurn > (existing?.lastTurn ?? 0);
  const status = !alive
    ? "missing"
    : (signal.status ?? (turnAdvancedWithoutStatus ? "working" : (existing?.status ?? "idle")));
  const busy = !alive ? false : (signal.busy ?? (status === "working" ? true : (existing?.busy ?? false)));
  const statusChangedAtMs =
    signal.statusChangedAtMs !== undefined ? signal.statusChangedAtMs : (existing?.statusChangedAtMs ?? null);
  hubStore.upsertTerminalWatermark({
    agentId: signal.agentId, terminalId: signal.terminalId ?? existing?.terminalId ?? null,
    status, busy, alive, lastSeq: signal.seq, lastTurn, statusChangedAtMs, updatedAt: nowIso,
  });
}
