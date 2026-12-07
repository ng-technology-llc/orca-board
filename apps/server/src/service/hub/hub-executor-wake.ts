import { randomBytes } from "node:crypto";
import type {
  AgentId,
  CircuitBreakerReason,
  HubAlert,
  ProjectId,
  RoleKind,
  WorkGroupId,
} from "@orca-board/contract";
import type { ServerLogger } from "../../adapters/logger.ts";
import type { HubInboxMessage, HubStoragePort, StoredHubRole } from "../../adapters/sqlite-hub-types.ts";
import {
  appendActionFailedEvent,
  computeBackoffIso,
  isSimulatedKillError,
  recordRoleActionRetry,
  type ActionOutcome,
} from "./hub-executor-actions.ts";
import { confirmWakeDeliveredInTx } from "./hub-role-state.ts";
import type { HubTestSabotage } from "./hub-service-types.ts";
import type {
  HubAgentRuntimeSnapshot,
  HubCoalescedWakeBatch,
  HubRoleRuntimePort,
} from "./hub-types.ts";

export interface HubTripRoleSlotInTxInput {
  readonly roleSlotKey: string;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly role: RoleKind;
  readonly reason: CircuitBreakerReason;
  readonly count: number;
  readonly limit: number;
  readonly nowIso: string;
  readonly emittedAlerts: HubAlert[];
}

export interface WakeExecContext {
  readonly hubStore: HubStoragePort;
  readonly runtime: HubRoleRuntimePort;
  readonly logger: ServerLogger;
  readonly maxRetries: number;
  readonly retryBaseMs: number;
  readonly now: () => Date;
  readonly testSabotage?: HubTestSabotage;
  readonly tripRoleSlotInTx: (params: HubTripRoleSlotInTxInput) => void;
  readonly pushAlerts: (alerts: readonly HubAlert[]) => void;
}

function isSendableSnapshot(snap: HubAgentRuntimeSnapshot | null): snap is HubAgentRuntimeSnapshot {
  if (snap === null || snap.busy) return false;
  return snap.status === "idle" || snap.status === "new_reply";
}

function isEntityHaltedOrDisbanded(hubStore: HubStoragePort, role: StoredHubRole): boolean {
  if (role.workGroupId !== null) {
    const wg = hubStore.getWorkGroup(role.workGroupId);
    return wg !== null && (wg.state === "halted" || wg.state === "disbanded");
  }
  const liaison = hubStore.getLiaison(role.projectId);
  return liaison !== null && liaison.state === "halted";
}

function buildWakeBatch(
  role: StoredHubRole,
  wakeId: string,
  messages: readonly HubInboxMessage[],
  terminalId: HubAgentRuntimeSnapshot["terminalId"],
): HubCoalescedWakeBatch | null {
  const first = messages[0];
  if (first === undefined || role.agentId === null) return null;
  return {
    wakeId, roleSlotKey: role.roleSlotKey, targetAgentId: role.agentId,
    terminalId: terminalId ?? role.terminalId, projectId: first.projectId,
    workGroupId: first.workGroupId, issueNumber: first.issueNumber, targetRole: first.targetRole,
    messageIds: messages.map((m) => m.messageId),
    ruleIds: [...new Set(messages.map((m) => m.ruleId))],
    triggerEvents: [...new Set(messages.map((m) => m.triggerEvent))],
    promptTemplateKeys: [...new Set(messages.map((m) => m.promptTemplateKey))],
    messages,
  };
}

function rollbackFailedWake(ctx: WakeExecContext, role: StoredHubRole, wakeId: string): void {
  const nowDate = ctx.now();
  const nowIso = nowDate.toISOString();
  const nextCount = role.actionRetryCount + 1;
  const nextRetryAt = computeBackoffIso(nowDate.getTime(), nextCount, ctx.retryBaseMs);
  ctx.hubStore.rollbackDispatchingWake({ roleSlotKey: role.roleSlotKey, wakeId, nowIso, nextRetryAt });
  if (nextCount === ctx.maxRetries) {
    appendActionFailedEvent({
      hubStore: ctx.hubStore, nowIso, projectId: role.projectId,
      workGroupId: role.workGroupId, issueNumber: role.issueNumber,
      actionKind: "dispatch_wake", targetKey: role.roleSlotKey,
    });
  }
}

function isRetryBlocked(role: StoredHubRole, maxRetries: number, nowMs: number): boolean {
  if (role.nextActionRetryAt !== null) return Date.parse(role.nextActionRetryAt) > nowMs;
  return role.actionRetryCount >= maxRetries;
}

function checkRoleEligibility(ctx: WakeExecContext, role: StoredHubRole | null, nowDate: Date): boolean {
  const skipBreaker = ctx.testSabotage?.skipCircuitBreaker === true;
  if (role === null || role.agentId === null) return false;
  if (!skipBreaker && (role.desiredState !== "running" || role.confirmedState !== "running" || role.trippedReason !== null)) return false;
  if (!skipBreaker && isEntityHaltedOrDisbanded(ctx.hubStore, role)) return false;
  if (isRetryBlocked(role, ctx.maxRetries, nowDate.getTime())) return false;
  return !ctx.hubStore.listDispatchingInbox().some((m) => m.roleSlotKey === role.roleSlotKey);
}

function checkLimitsAndClaimWake(
  ctx: WakeExecContext,
  roleSlotKey: string,
): { readonly batch: HubCoalescedWakeBatch; readonly role: StoredHubRole } | null {
  const emittedAlerts: HubAlert[] = [];
  const nowDate = ctx.now();
  const nowIso = nowDate.toISOString();
  const skipBreaker = ctx.testSabotage?.skipCircuitBreaker === true;
  const result = ctx.hubStore.runSyncTx(() => {
    const role = ctx.hubStore.getRole(roleSlotKey);
    if (!checkRoleEligibility(ctx, role, nowDate) || role === null || role.agentId === null) return null;
    const pending = ctx.hubStore.listPendingInboxForSlot(roleSlotKey);
    if (pending.length === 0) return null;

    if (!skipBreaker && role.wakeCount >= role.maxWakeCount) {
      ctx.tripRoleSlotInTx({
        roleSlotKey, projectId: role.projectId, workGroupId: role.workGroupId, issueNumber: role.issueNumber,
        role: role.role, reason: "wake_limit", count: role.wakeCount, limit: role.maxWakeCount, nowIso, emittedAlerts,
      });
      return null;
    }
    if (!skipBreaker && nowDate.getTime() >= Date.parse(role.timeoutAt)) {
      const elapsedMin = Math.max(1, Math.ceil((nowDate.getTime() - Date.parse(role.startedAt)) / 60_000));
      const limitMin = Math.max(1, Math.ceil((Date.parse(role.timeoutAt) - Date.parse(role.startedAt)) / 60_000));
      ctx.tripRoleSlotInTx({
        roleSlotKey, projectId: role.projectId, workGroupId: role.workGroupId, issueNumber: role.issueNumber,
        role: role.role, reason: "stuck_after_restart", count: elapsedMin, limit: limitMin, nowIso, emittedAlerts,
      });
      return null;
    }
    const snap = ctx.runtime.getAgentRuntimeSnapshot(role.agentId);
    if (!isSendableSnapshot(snap)) return null;

    const wakeId = `wake:${randomBytes(9).toString("hex")}`;
    const selected = ctx.testSabotage?.uncoalescedWakes === true ? pending.slice(0, 1) : pending;
    const batch = buildWakeBatch(role, wakeId, selected, snap.terminalId);
    if (batch === null) return null;
    const claimed = ctx.hubStore.claimPendingInboxForWake({
      roleSlotKey, messageIds: batch.messageIds, wakeId, targetAgentId: role.agentId, nowIso,
    });
    return claimed > 0 ? { batch, role } : null;
  });
  if (emittedAlerts.length > 0) ctx.pushAlerts(emittedAlerts);
  return result;
}

function rollbackSentWake(
  ctx: WakeExecContext,
  role: StoredHubRole,
  wakeId: string,
  resetRetries: boolean,
): void {
  const nowDate = ctx.now();
  const nowIso = nowDate.toISOString();
  const nextCount = resetRetries ? 0 : role.actionRetryCount + 1;
  const nextRetryAt = resetRetries ? null : computeBackoffIso(nowDate.getTime(), nextCount, ctx.retryBaseMs);
  ctx.hubStore.rollbackDispatchingWake({
    roleSlotKey: role.roleSlotKey, wakeId, nowIso, nextRetryAt, includeSent: true, resetRetries,
  });
  if (!resetRetries && nextCount === ctx.maxRetries) {
    appendActionFailedEvent({
      hubStore: ctx.hubStore, nowIso, projectId: role.projectId,
      workGroupId: role.workGroupId, issueNumber: role.issueNumber,
      actionKind: "confirm_wake", targetKey: role.roleSlotKey,
    });
  }
}

async function confirmSentWakeOrBackoff(
  ctx: WakeExecContext,
  role: StoredHubRole,
  wakeId: string,
): Promise<ActionOutcome> {
  if (role.agentId === null) return { ok: false, reason: "missing_agent" };
  try {
    const confirmed = await ctx.runtime.confirmWakeRead({ agentId: role.agentId, wakeId });
    if (confirmed) {
      confirmWakeDeliveredInTx({ hubStore: ctx.hubStore, roleSlotKey: role.roleSlotKey, wakeId, nowDate: ctx.now() });
      return { ok: true };
    }
    if (role.actionRetryCount + 1 >= ctx.maxRetries) {
      rollbackSentWake(ctx, role, wakeId, false);
      return { ok: false, reason: "sent_unconfirmed_rolled_back" };
    }
  } catch (err: unknown) {
    if (isSimulatedKillError(err)) throw err;
    ctx.logger.warn("hub_executor_confirm_wake_read_failed", { roleSlotKey: role.roleSlotKey, wakeId, error: err });
  }
  recordRoleActionRetry({
    hubStore: ctx.hubStore, role, actionKind: "confirm_wake",
    maxRetries: ctx.maxRetries, retryBaseMs: ctx.retryBaseMs, nowDate: ctx.now(), keepCooldownRetry: true,
  });
  return { ok: false, reason: "confirm_wake_pending" };
}

export async function executeWakeSlot(ctx: WakeExecContext, roleSlotKey: string): Promise<ActionOutcome> {
  const claimed = checkLimitsAndClaimWake(ctx, roleSlotKey);
  if (claimed === null) return { ok: false, reason: "not_ready" };
  try {
    const dispatchRes = await ctx.runtime.dispatchWake(claimed.batch);
    if (!dispatchRes.delivered) {
      rollbackFailedWake(ctx, claimed.role, claimed.batch.wakeId);
      return { ok: false, reason: dispatchRes.reason ?? "deferred" };
    }
    ctx.hubStore.markInboxSentByWakeId(claimed.batch.wakeId);
    return await confirmSentWakeOrBackoff(ctx, claimed.role, claimed.batch.wakeId);
  } catch (err: unknown) {
    if (isSimulatedKillError(err)) throw err;
    ctx.logger.error("hub_executor_wake_failed", { roleSlotKey, error: err });
    rollbackFailedWake(ctx, claimed.role, claimed.batch.wakeId);
    return { ok: false, reason: "dispatch_error", error: err };
  }
}

function inspectInFlightTarget(
  ctx: WakeExecContext,
  role: StoredHubRole,
  targetAgentId: AgentId | null,
): { readonly checkAgentId: AgentId | null; readonly agentChanged: boolean; readonly staleTarget: boolean } {
  const agentChanged = targetAgentId !== null && role.agentId !== targetAgentId;
  const checkAgentId = targetAgentId ?? role.agentId;
  const targetAlive = checkAgentId !== null && ctx.runtime.getAgentRuntimeSnapshot(checkAgentId) !== null;
  return { checkAgentId, agentChanged, staleTarget: agentChanged || role.confirmedState === "lost" || !targetAlive };
}

export async function executeInFlightWakeConfirm(
  ctx: WakeExecContext,
  params: {
    readonly roleSlotKey: string;
    readonly wakeId: string;
    readonly isSent: boolean;
    readonly targetAgentId: AgentId | null;
  },
): Promise<ActionOutcome> {
  const role = ctx.hubStore.getRole(params.roleSlotKey);
  if (role === null) return { ok: false, reason: "missing_role" };
  const { checkAgentId, staleTarget } = inspectInFlightTarget(ctx, role, params.targetAgentId);

  if (!staleTarget && isRetryBlocked(role, ctx.maxRetries, ctx.now().getTime())) {
    return { ok: false, reason: "backoff" };
  }
  if (checkAgentId === null) {
    rollbackSentWake(ctx, role, params.wakeId, true);
    return { ok: false, reason: "reverted_missing_agent" };
  }
  try {
    const confirmed = await ctx.runtime.confirmWakeRead({ agentId: checkAgentId, wakeId: params.wakeId });
    if (confirmed) {
      confirmWakeDeliveredInTx({ hubStore: ctx.hubStore, roleSlotKey: params.roleSlotKey, wakeId: params.wakeId, nowDate: ctx.now() });
      return { ok: true };
    }
    if (!params.isSent || staleTarget || role.actionRetryCount + 1 >= ctx.maxRetries) {
      rollbackSentWake(ctx, role, params.wakeId, staleTarget);
      return { ok: false, reason: staleTarget ? "reverted_stale_target" : "reverted_unconfirmed" };
    }
  } catch (err: unknown) {
    if (isSimulatedKillError(err)) throw err;
    ctx.logger.warn("hub_executor_confirm_inflight_failed", { roleSlotKey: params.roleSlotKey, wakeId: params.wakeId, error: err });
  }
  recordRoleActionRetry({
    hubStore: ctx.hubStore, role, actionKind: "confirm_wake",
    maxRetries: ctx.maxRetries, retryBaseMs: ctx.retryBaseMs, nowDate: ctx.now(), keepCooldownRetry: true,
  });
  return { ok: false, reason: "confirm_pending" };
}
