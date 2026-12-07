import type { AgentId } from "@orca-board/contract";
import type { ServerLogger } from "../../adapters/logger.ts";
import type { HubStoragePort } from "../../adapters/sqlite-hub-types.ts";
import { isSimulatedKillError, withTimeout } from "./hub-executor-actions.ts";
import { confirmWakeDeliveredInTx } from "./hub-role-state.ts";
import type {
  HubExternalSnapshotPort,
  HubGitHubWorkItemSnapshot,
  HubHerdrTerminalSnapshot,
  HubRoleRuntimePort,
} from "./hub-types.ts";

export function fetchHerdrSnapshotWithTimeout(
  port: HubExternalSnapshotPort,
  timeoutMs: number,
): Promise<{ readonly seq: number; readonly terminals: readonly HubHerdrTerminalSnapshot[] }> {
  return withTimeout(port.fetchHerdrSnapshot(), timeoutMs, "herdr-core snapshot");
}

export async function fetchGitHubSnapshotSafely(
  port: HubExternalSnapshotPort,
  timeoutMs: number,
): Promise<{ readonly ok: boolean; readonly items: readonly HubGitHubWorkItemSnapshot[]; readonly error: string | null }> {
  try {
    const items = await withTimeout(port.fetchGitHubSnapshot(), timeoutMs, "GitHub snapshot");
    return { ok: true, items, error: null };
  } catch (err: unknown) {
    return { ok: false, items: [], error: err instanceof Error ? err.message : String(err) };
  }
}

async function settleSingleWakeGroup(params: {
  readonly hubStore: HubStoragePort;
  readonly runtime: HubRoleRuntimePort;
  readonly logger: ServerLogger;
  readonly nowDate: Date;
  readonly roleSlotKey: string;
  readonly wakeId: string;
  readonly isSent: boolean;
  readonly targetAgentId: AgentId | null;
  readonly skipConfirmWakeRead?: boolean;
}): Promise<number> {
  const nowIso = params.nowDate.toISOString();
  const role = params.hubStore.getRole(params.roleSlotKey);
  const roleHalted = role !== null && (
    role.trippedReason !== null ||
    (role.workGroupId !== null
      ? params.hubStore.getWorkGroup(role.workGroupId)?.state === "halted"
      : params.hubStore.getLiaison(role.projectId)?.state === "halted")
  );
  const targetStatus = roleHalted ? "parked" : "pending";
  const agentChanged = params.targetAgentId !== null && role?.agentId !== params.targetAgentId;
  const checkAgentId = params.targetAgentId ?? role?.agentId ?? null;
  if (checkAgentId === null) {
    return params.hubStore.rollbackDispatchingWake({
      roleSlotKey: params.roleSlotKey, wakeId: params.wakeId, nowIso, nextRetryAt: null,
      includeSent: true, resetRetries: true, targetStatus,
    });
  }
  const targetAlive = params.runtime.getAgentRuntimeSnapshot(checkAgentId) !== null;
  const staleTarget = role === null || agentChanged || role.confirmedState === "lost" || !targetAlive;
  try {
    const readConfirmed = params.skipConfirmWakeRead === true
      ? true
      : await params.runtime.confirmWakeRead({ agentId: checkAgentId, wakeId: params.wakeId });
    if (readConfirmed) {
      return confirmWakeDeliveredInTx({
        hubStore: params.hubStore, roleSlotKey: params.roleSlotKey, wakeId: params.wakeId, nowDate: params.nowDate,
      });
    }
    if (!params.isSent || staleTarget) {
      return params.hubStore.rollbackDispatchingWake({
        roleSlotKey: params.roleSlotKey, wakeId: params.wakeId, nowIso, nextRetryAt: null,
        includeSent: true, resetRetries: staleTarget, targetStatus,
      });
    }
    return 0;
  } catch (err: unknown) {
    if (isSimulatedKillError(err)) throw err;
    params.logger.warn("hub_reconcile_confirm_wake_read_failed", {
      roleSlotKey: params.roleSlotKey, wakeId: params.wakeId, error: err,
    });
    return 0;
  }
}

export async function settleDispatchingWakesViaConversation(params: {
  readonly hubStore: HubStoragePort;
  readonly runtime: HubRoleRuntimePort;
  readonly logger: ServerLogger;
  readonly nowDate: Date;
  readonly skipConfirmWakeRead?: boolean;
}): Promise<number> {
  const dispatching = params.hubStore.listDispatchingInbox();
  if (dispatching.length === 0) return 0;

  const grouped = new Map<string, { readonly roleSlotKey: string; readonly wakeId: string; readonly isSent: boolean; readonly targetAgentId: AgentId | null }>();
  for (const msg of dispatching) {
    if (msg.wakeId === null) continue;
    const prev = grouped.get(msg.wakeId);
    grouped.set(msg.wakeId, {
      roleSlotKey: msg.roleSlotKey, wakeId: msg.wakeId,
      isSent: (prev?.isSent ?? false) || msg.status === "sent",
      targetAgentId: prev?.targetAgentId ?? msg.targetAgentId,
    });
  }

  let settled = 0;
  for (const item of grouped.values()) {
    settled += await settleSingleWakeGroup({
      hubStore: params.hubStore, runtime: params.runtime, logger: params.logger,
      nowDate: params.nowDate, ...item,
      ...(params.skipConfirmWakeRead === true ? { skipConfirmWakeRead: true } : {}),
    });
  }
  return settled;
}
