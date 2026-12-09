import { randomBytes } from "node:crypto";
import {
  HubAlertIdSchema,
  type HubAlert,
  type HubTriggerEvent,
  type ProjectId,
  type WorkGroupId,
  type WorkGroupStoppedForOwnerReason,
} from "@orca-board/contract";
import type { HubStateWritePort } from "../../../adapters/sqlite-hub-state-writer.ts";
import type { HubStoragePort } from "../../../adapters/sqlite-hub-types.ts";
import { releaseScopeLockAndPromoteAtomicInTx } from "../fast-lane-states/scope-lock-service.ts";
import type { InboxDropAuditEntry } from "../hub-inbox-validity.ts";
import type { HubRuleEffectHandlers } from "../hub-types.ts";

export type NonBreakerTerminalWorkGroupState = "escalated" | "stopped_for_owner";

export interface TerminalClosureContext {
  readonly hubStore: HubStoragePort;
  readonly stateWriter: HubStateWritePort;
  readonly nowIso: string;
  readonly emittedAlerts: HubAlert[];
  readonly droppedInboxEntries?: InboxDropAuditEntry[];
  readonly effectHandlers?: HubRuleEffectHandlers;
}

export function isNonBreakerTerminalWorkGroupState(
  state: string,
): state is NonBreakerTerminalWorkGroupState {
  return state === "escalated" || state === "stopped_for_owner";
}

function createTerminalAlertId(): HubAlert["alertId"] {
  return HubAlertIdSchema.parse(`alt:${randomBytes(9).toString("hex")}`);
}

function resolveStoppedReason(
  triggerEvent: HubTriggerEvent | undefined,
  permanentConfigError: boolean | undefined,
): WorkGroupStoppedForOwnerReason {
  if (permanentConfigError === true) return "permanent_config_error";
  if (triggerEvent === "alarm_fact_check_stuck") return "alarm_stuck";
  if (triggerEvent === "token_budget_exceeded") return "token_budget_exceeded";
  if (triggerEvent === "merge_failed") return "merge_failed";
  if (triggerEvent === "external_unverified_merge") return "external_unverified_merge";
  return "owner_attention_required";
}

function buildTerminalAlert(params: {
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly targetState: NonBreakerTerminalWorkGroupState;
  readonly triggerEvent?: HubTriggerEvent;
  readonly permanentConfigError?: boolean;
  readonly nowIso: string;
}): HubAlert {
  const base = {
    alertId: createTerminalAlertId(),
    projectId: params.projectId,
    workGroupId: params.workGroupId,
    issueNumber: params.issueNumber,
    agentId: null,
    createdAt: params.nowIso,
    resolvedAt: null,
  } as const;
  if (params.targetState === "escalated") {
    return {
      ...base,
      kind: "work_group_escalated",
      severity: "warning",
      params: { reason: "fast_track_escalated" },
    };
  }
  return {
    ...base,
    kind: "work_group_stopped_for_owner",
    severity: "critical",
    params: { reason: resolveStoppedReason(params.triggerEvent, params.permanentConfigError) },
  };
}

function retireWorkGroupRolesAndCancelActiveAlarmsInTx(
  ctx: TerminalClosureContext,
  workGroupId: WorkGroupId,
  stopReason: NonBreakerTerminalWorkGroupState | "disbanded",
): void {
  for (const role of ctx.hubStore.listRoles()) {
    if (role.workGroupId !== workGroupId) continue;
    if (role.agentId !== null) {
      const roleInstanceId =
        ctx.hubStore.findRoleInstanceIdByAgentId(role.agentId) ?? `legacy:${role.agentId}`;
      ctx.hubStore.insertRetiringRoleInstance({
        roleInstanceId,
        agentId: role.agentId,
        terminalId: role.terminalId,
        roleSlotKey: role.roleSlotKey,
        workGroupId,
        stopReason,
        stopCompleted: false,
        tokenSyncDone: false,
        retryCount: 0,
        nextRetryAt: null,
        createdAt: ctx.nowIso,
        updatedAt: ctx.nowIso,
      });
    }
    ctx.hubStore.upsertRole({
      ...role,
      agentId: null,
      terminalId: null,
      desiredState: "stopped",
      confirmedState: "stopped",
      activeHubTurn: false,
      actionRetryCount: 0,
      nextActionRetryAt: null,
      waitingSince: null,
      waitWarnedAt: null,
      updatedAt: ctx.nowIso,
    });
    for (const alarm of ctx.hubStore.listAlarmsForSlot(role.roleSlotKey)) {
      if (alarm.state === "armed" || alarm.state === "paused_waiting") {
        ctx.hubStore.cancelAlarm(alarm.alarmKey, ctx.nowIso);
      }
    }
  }
}

/**
 * Performs atomic non-breaker terminal closure when a work group enters
 * `escalated` or `stopped_for_owner` (ADR 0023 §7, FL-INV4, #266 3c②/3c③/3c⑤):
 * retires all group role slots, cancels active (non-fired) alarms, drops
 * pending/parked inbox messages, persists an alert, and releases/promotes scope locks.
 */
export function closeWorkGroupForNonBreakerTerminalInTx(
  ctx: TerminalClosureContext,
  params: {
    readonly projectId: ProjectId;
    readonly workGroupId: WorkGroupId;
    readonly issueNumber: number | null;
    readonly targetState: NonBreakerTerminalWorkGroupState;
    readonly triggerEvent?: HubTriggerEvent;
    readonly permanentConfigError?: boolean;
  },
): void {
  retireWorkGroupRolesAndCancelActiveAlarmsInTx(ctx, params.workGroupId, params.targetState);
  const dropped = ctx.hubStore.dropInboxForWorkGroup({
    workGroupId: params.workGroupId,
    dropReason: params.targetState,
    droppedAtIso: ctx.nowIso,
  });
  for (const message of dropped) {
    ctx.droppedInboxEntries?.push({
      message,
      dropReason: params.targetState,
      expectedState: null,
      actualState: params.targetState,
    });
  }
  const alert = buildTerminalAlert({
    projectId: params.projectId,
    workGroupId: params.workGroupId,
    issueNumber: params.issueNumber,
    targetState: params.targetState,
    ...(params.triggerEvent !== undefined ? { triggerEvent: params.triggerEvent } : {}),
    ...(params.permanentConfigError !== undefined ? { permanentConfigError: params.permanentConfigError } : {}),
    nowIso: ctx.nowIso,
  });
  ctx.hubStore.saveHubAlert(alert);
  ctx.emittedAlerts.push(alert);

  const releaseInput = {
    projectId: params.projectId,
    workGroupId: params.workGroupId,
    nowIso: ctx.nowIso,
  };
  if (ctx.effectHandlers?.releaseScopeLockAndPromoteInTx !== undefined) {
    ctx.effectHandlers.releaseScopeLockAndPromoteInTx(releaseInput);
  } else {
    releaseScopeLockAndPromoteAtomicInTx(ctx.hubStore, releaseInput);
  }
}

export function closeWorkGroupForDisbandedInTx(
  ctx: TerminalClosureContext,
  params: { readonly projectId: ProjectId; readonly workGroupId: WorkGroupId },
): void {
  retireWorkGroupRolesAndCancelActiveAlarmsInTx(ctx, params.workGroupId, "disbanded");
  const dropped = ctx.hubStore.dropInboxForWorkGroup({
    workGroupId: params.workGroupId,
    dropReason: "disbanded",
    droppedAtIso: ctx.nowIso,
  });
  for (const message of dropped) {
    ctx.droppedInboxEntries?.push({
      message, dropReason: "disbanded", expectedState: null, actualState: "disbanded",
    });
  }
  const releaseInput = { projectId: params.projectId, workGroupId: params.workGroupId, nowIso: ctx.nowIso };
  if (ctx.effectHandlers?.releaseScopeLockAndPromoteInTx !== undefined) {
    ctx.effectHandlers.releaseScopeLockAndPromoteInTx(releaseInput);
  } else {
    releaseScopeLockAndPromoteAtomicInTx(ctx.hubStore, releaseInput);
  }
}

function applyPermanentFailureTargetInTx(params: {
  readonly hubStore: HubStoragePort;
  readonly stateWriter: HubStateWritePort;
  readonly role: NonNullable<ReturnType<HubStoragePort["getRole"]>>;
  readonly nowIso: string;
  readonly emittedAlerts: HubAlert[];
  readonly droppedInboxEntries: InboxDropAuditEntry[];
  readonly effectHandlers?: HubRuleEffectHandlers;
}): void {
  const { hubStore, stateWriter, role, nowIso, emittedAlerts, droppedInboxEntries, effectHandlers } = params;
  if (role.workGroupId === null) {
    const alert = buildTerminalAlert({
      projectId: role.projectId, workGroupId: null, issueNumber: role.issueNumber,
      targetState: "stopped_for_owner", permanentConfigError: true, nowIso,
    });
    hubStore.saveHubAlert(alert);
    emittedAlerts.push(alert);
    return;
  }
  const wg = hubStore.getWorkGroup(role.workGroupId);
  if (
    wg === null ||
    wg.state === "stopped_for_owner" ||
    wg.state === "escalated" ||
    wg.state === "disbanded" ||
    wg.state === "completed"
  ) {
    return;
  }
  stateWriter.updateWorkGroup({
    ...wg, state: "stopped_for_owner", stateEpoch: wg.stateEpoch + 1, updatedAt: nowIso,
  });
  closeWorkGroupForNonBreakerTerminalInTx(
    {
      hubStore, stateWriter, nowIso, emittedAlerts, droppedInboxEntries,
      ...(effectHandlers !== undefined ? { effectHandlers } : {}),
    },
    {
      projectId: wg.projectId, workGroupId: wg.workGroupId, issueNumber: role.issueNumber,
      targetState: "stopped_for_owner", permanentConfigError: true,
    },
  );
}

/**
 * Handles deterministic role-spawn configuration hard error (`permanent_failure`)
 * in a single synchronous transaction (#266 3c⑤): stops retrying the slot,
 * transitions its work group to `stopped_for_owner`, persists an alert, retires
 * group roles, clears inbox, and releases/promotes scope locks.
 */
export function stopWorkGroupForPermanentRespawnFailureInTx(params: {
  readonly hubStore: HubStoragePort;
  readonly stateWriter: HubStateWritePort;
  readonly roleSlotKey: string;
  readonly maxRetries: number;
  readonly nowIso: string;
  readonly effectHandlers?: HubRuleEffectHandlers;
}): {
  readonly emittedAlerts: readonly HubAlert[];
  readonly droppedInboxEntries: readonly InboxDropAuditEntry[];
} {
  const emittedAlerts: HubAlert[] = [];
  const droppedInboxEntries: InboxDropAuditEntry[] = [];
  params.hubStore.runSyncTx(() => {
    const role = params.hubStore.getRole(params.roleSlotKey);
    if (role === null) return;
    applyPermanentFailureTargetInTx({
      hubStore: params.hubStore, stateWriter: params.stateWriter, role, nowIso: params.nowIso,
      emittedAlerts, droppedInboxEntries,
      ...(params.effectHandlers !== undefined ? { effectHandlers: params.effectHandlers } : {}),
    });
    const latest = params.hubStore.getRole(params.roleSlotKey);
    if (latest !== null) {
      params.hubStore.upsertRole({
        ...latest, desiredState: "stopped", confirmedState: "stopped",
        actionRetryCount: params.maxRetries, nextActionRetryAt: null,
        waitingSince: null, waitWarnedAt: null, updatedAt: params.nowIso,
      });
    }
  });
  return { emittedAlerts, droppedInboxEntries };
}
