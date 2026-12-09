import type { AgentId, HubAlert } from "@orca-board/contract";
import { z } from "zod";
import type { HubStateWritePort } from "../../../adapters/sqlite-hub-state-writer.ts";
import type { HubStoragePort, StoredHubAlarm, StoredHubEvent } from "../../../adapters/sqlite-hub-types.ts";
import { evaluateStuckFacts } from "../hub-alarm-eval.ts";
import type { InboxDropAuditEntry } from "../hub-inbox-validity.ts";
import { appendManagedRoleLostEventInTx, defaultResetScopesForRole, transitionRolePhaseInTx } from "../hub-role-state.ts";
import type { HubTestSabotage } from "../hub-service-types.ts";
import type { HubLimitsConfig, HubRuleAppliedCallback, HubRuleEffectHandlers, HubTransitionRule } from "../hub-types.ts";
import { isRegisteredHubTriggerEvent } from "../hub-wake-rules.ts";
import { applyBusinessTriggerInTx, createHubAlertId, type SyncStepContext } from "./hub-processor-rules.ts";
import { AlarmProbePayloadSchema, BreakerResetPayloadSchema, runSabotagedEventTxIfMatched } from "./hub-processor-sabotage.ts";
import { restoreHaltedEntitiesAfterResetInTx } from "./hub-processor-state.ts";
import { processUnprocessedWatermarksSync } from "./hub-watermark-processor.ts";

const RoleLostPayloadSchema = z.object({ roleSlotKey: z.string().min(1) });

function fireStuckAlarmInTx(ctx: SyncStepContext, event: StoredHubEvent, alarm: StoredHubAlarm, checkedAt: string): void {
  const fired = ctx.hubStore.updateAlarmStateCas({
    alarmKey: alarm.alarmKey, expectedGeneration: alarm.generation,
    nextState: "fired", firedAt: checkedAt, nowIso: ctx.nowIso,
  });
  if (fired === null) return;
  applyBusinessTriggerInTx(ctx, {
    layer: event.layer, triggerEvent: "alarm_fact_check_stuck", projectId: alarm.projectId,
    workGroupId: alarm.workGroupId, issueNumber: alarm.issueNumber,
    subjectKey: `${alarm.alarmKey}:${alarm.dueAt}`,
    payload: { alarmKey: alarm.alarmKey, stuckRoleSlotKey: alarm.roleSlotKey, checkedAt, verdict: "suspected_stuck" },
  });
}

function handleAlarmFactResultInTx(ctx: SyncStepContext, event: StoredHubEvent): void {
  const parsed = AlarmProbePayloadSchema.parse(event.payload);
  const alarm = ctx.hubStore.getAlarm(parsed.alarmKey);
  if (alarm === null || alarm.state !== "armed" || alarm.generation !== parsed.generation) return;

  const checkedAtMs = Date.parse(parsed.checkedAt);
  const verdict = evaluateStuckFacts(alarm, parsed.facts, checkedAtMs);
  if (verdict === "active_progress") {
    ctx.hubStore.updateAlarmStateCas({
      alarmKey: alarm.alarmKey, expectedGeneration: alarm.generation, nextState: "armed",
      dueAt: new Date(checkedAtMs + alarm.durationMs).toISOString(),
      baselineStatusChangedMs: parsed.facts.statusChangedAtMs ?? checkedAtMs,
      baselineScreenDigest: parsed.facts.screenDigest ?? alarm.baselineScreenDigest,
      baselineConversationWriteMs: parsed.facts.conversationLastWriteMs ?? alarm.baselineConversationWriteMs,
      nowIso: ctx.nowIso,
    });
    return;
  }
  if (verdict === "waiting" || verdict === "not_working") {
    ctx.hubStore.updateAlarmStateCas({
      alarmKey: alarm.alarmKey, expectedGeneration: alarm.generation,
      nextState: "paused_waiting", nowIso: ctx.nowIso,
    });
    return;
  }
  if (verdict === "process_gone") {
    ctx.hubStore.updateAlarmStateCas({
      alarmKey: alarm.alarmKey, expectedGeneration: alarm.generation,
      nextState: "cancelled", nowIso: ctx.nowIso,
    });
    const role = ctx.hubStore.getRole(alarm.roleSlotKey);
    if (role !== null) {
      const lostRole = transitionRolePhaseInTx({
        hubStore: ctx.hubStore, role, confirmedState: role.desiredState === "running" ? "lost" : "stopped",
        activeHubTurn: false, nowIso: ctx.nowIso,
      });
      if (lostRole.desiredState === "running") {
        appendManagedRoleLostEventInTx({
          hubStore: ctx.hubStore, role: lostRole,
          dedupKey: `alarm:${alarm.alarmKey}:g${String(alarm.generation)}`, nowIso: ctx.nowIso,
        });
      }
    }
    return;
  }
  fireStuckAlarmInTx(ctx, event, alarm, parsed.checkedAt);
}

function handleOwnerBreakerResetInTx(ctx: SyncStepContext, event: StoredHubEvent): void {
  const parsed = BreakerResetPayloadSchema.parse(event.payload);
  const role = ctx.hubStore.getRole(parsed.roleSlotKey);
  let scopesToReset: readonly string[] = parsed.resetRuleScopeKeys ?? [];
  if (role !== null) {
    const timeoutMs = parsed.extendTimeoutMs ?? ctx.limits.roleTimeoutMs;
    const restoredRole = ctx.hubStore.upsertRole({
      ...role, desiredState: "running", startedAt: ctx.nowIso,
      timeoutAt: new Date(Date.parse(ctx.nowIso) + timeoutMs).toISOString(),
      wakeCount: 0, bypassTurnCount: 0, expectedHubTurns: 0, activeHubTurn: false,
      trippedReason: null, trippedAt: null, actionRetryCount: 0, nextActionRetryAt: null,
      updatedAt: ctx.nowIso,
    });
    ctx.hubStore.unparkInboxForSlot(parsed.roleSlotKey);
    restoreHaltedEntitiesAfterResetInTx(ctx, restoredRole);
    if (parsed.resetRuleScopeKeys === undefined) scopesToReset = defaultResetScopesForRole(restoredRole);
  } else {
    ctx.hubStore.unparkInboxForSlot(parsed.roleSlotKey);
  }
  for (const scopeKey of scopesToReset) {
    ctx.hubStore.resetRuleTriggerCounts(scopeKey);
  }
}

function handleRoleLostInTx(ctx: SyncStepContext, event: StoredHubEvent): void {
  const parsed = RoleLostPayloadSchema.parse(event.payload);
  const role = ctx.hubStore.getRole(parsed.roleSlotKey);
  if (role !== null) {
    transitionRolePhaseInTx({
      hubStore: ctx.hubStore, role, confirmedState: role.desiredState === "running" ? "lost" : "stopped",
      activeHubTurn: false, nowIso: ctx.nowIso,
    });
  }
  ctx.hubStore.cancelAlarmsForSlot(parsed.roleSlotKey, ctx.nowIso);
  const alert: HubAlert = {
    alertId: createHubAlertId(), kind: "circuit_breaker_tripped", severity: "critical",
    projectId: event.projectId, workGroupId: event.workGroupId, issueNumber: event.issueNumber,
    agentId: role?.agentId ?? null, createdAt: ctx.nowIso, resolvedAt: null,
    params: { reason: "stuck_after_restart", count: 1, limit: 1 },
  };
  ctx.hubStore.saveHubAlert(alert);
  ctx.emittedAlerts.push(alert);
}

function handleWorkGroupDisbandedInTx(ctx: SyncStepContext, event: StoredHubEvent): void {
  if (event.workGroupId === null) return;
  const wg = ctx.hubStore.getWorkGroup(event.workGroupId);
  if (wg !== null) {
    const nextEpoch = wg.state !== "disbanded" ? wg.stateEpoch + 1 : wg.stateEpoch;
    ctx.stateWriter.updateWorkGroup({ ...wg, state: "disbanded", stateEpoch: nextEpoch, archivedAt: ctx.nowIso, updatedAt: ctx.nowIso });
  }
  const deadAgentIds: AgentId[] = [];
  for (const role of ctx.hubStore.listRoles()) {
    if (role.workGroupId !== event.workGroupId) continue;
    transitionRolePhaseInTx({ hubStore: ctx.hubStore, role, desiredState: "stopped", activeHubTurn: false, nowIso: ctx.nowIso });
    ctx.hubStore.cancelAlarmsForSlot(role.roleSlotKey, ctx.nowIso);
    if (role.agentId !== null) deadAgentIds.push(role.agentId);
  }
  if (ctx.testSabotage?.skipStaleWakeCheck !== true) {
    const dropped = ctx.hubStore.dropInboxForWorkGroup({
      workGroupId: event.workGroupId, dropReason: "work_group_disbanded", droppedAtIso: ctx.nowIso,
    });
    for (const msg of dropped) {
      ctx.droppedInboxEntries?.push({
        message: msg, dropReason: "work_group_disbanded", expectedState: null, actualState: "disbanded",
      });
    }
  }
  ctx.hubStore.deleteTerminalWatermarks(deadAgentIds);
  ctx.effectHandlers?.releaseScopeLockAndPromoteInTx?.({
    projectId: event.projectId, workGroupId: event.workGroupId, nowIso: ctx.nowIso,
  });
  ctx.hubStore.archiveProcessedEventsForQueue(event.queueKey);
}

function handleActionFailedInTx(ctx: SyncStepContext, event: StoredHubEvent): void {
  const alert: HubAlert = {
    alertId: createHubAlertId(), kind: "circuit_breaker_tripped", severity: "critical",
    projectId: event.projectId, workGroupId: event.workGroupId, issueNumber: event.issueNumber,
    agentId: null, createdAt: ctx.nowIso, resolvedAt: null, params: { reason: "stuck_after_restart", count: 1, limit: 1 },
  };
  ctx.hubStore.saveHubAlert(alert);
  ctx.emittedAlerts.push(alert);
}

function isQueueHalted(hubStore: HubStoragePort, event: StoredHubEvent): boolean {
  if (event.workGroupId !== null) return hubStore.getWorkGroup(event.workGroupId)?.queueHalted === true;
  return hubStore.getLiaison(event.projectId)?.queueHalted === true;
}

function isEntityBreakerHalted(hubStore: HubStoragePort, event: StoredHubEvent): boolean {
  if (event.workGroupId !== null) {
    if (hubStore.getWorkGroup(event.workGroupId)?.state === "halted") return true;
    if (event.layer === "sub_task" && event.issueNumber !== null) {
      return hubStore.getSubTask(event.workGroupId, event.issueNumber)?.state === "halted";
    }
    return false;
  }
  return hubStore.getLiaison(event.projectId)?.state === "halted";
}

function isHaltedControlEvent(triggerEvent: StoredHubEvent["triggerEvent"]): boolean {
  return triggerEvent === "owner_breaker_reset" || triggerEvent === "work_group_disbanded" ||
    triggerEvent === "action_failed" || triggerEvent === "managed_role_lost";
}

function pickNextRunnableEvent(hubStore: HubStoragePort, queueKey: string): StoredHubEvent | null {
  const next = hubStore.peekNextPendingEventForQueue(queueKey);
  if (next === null || isQueueHalted(hubStore, next)) return null;
  if (isEntityBreakerHalted(hubStore, next) && !isHaltedControlEvent(next.triggerEvent)) {
    return hubStore.peekNextPendingControlEventForQueue(queueKey);
  }
  return next;
}

function haltQueueAfterSyncError(
  hubStore: HubStoragePort, stateWriter: HubStateWritePort, event: StoredHubEvent, errorCode: string, nowIso: string,
): HubAlert {
  const alert: HubAlert = {
    alertId: createHubAlertId(), kind: "circuit_breaker_tripped", severity: "critical",
    projectId: event.projectId, workGroupId: event.workGroupId, issueNumber: event.issueNumber,
    agentId: null, createdAt: nowIso, resolvedAt: null,
    params: { reason: "stuck_after_restart", count: 1, limit: 1 },
  };
  hubStore.runSyncTx(() => {
    hubStore.markEventHalted(event.eventSeq, errorCode, nowIso);
    if (event.workGroupId !== null) stateWriter.setWorkGroupQueueHalted(event.workGroupId, true, errorCode, nowIso);
    else stateWriter.setLiaisonQueueHalted(event.projectId, true, errorCode, nowIso);
    hubStore.saveHubAlert(alert);
  });
  return alert;
}

function executeEventBodyInTx(ctx: SyncStepContext, event: StoredHubEvent): void {
  if (event.payload["__injectSyncError"] === true) throw new Error("INJECTED_SYNC_TX_ERROR");
  if (event.triggerEvent === "alarm_fact_check_result") { handleAlarmFactResultInTx(ctx, event); return; }
  if (event.triggerEvent === "owner_breaker_reset") { handleOwnerBreakerResetInTx(ctx, event); return; }
  if (event.triggerEvent === "managed_role_lost") { handleRoleLostInTx(ctx, event); return; }
  if (event.triggerEvent === "action_failed") { handleActionFailedInTx(ctx, event); return; }
  if (event.triggerEvent === "work_group_disbanded") { handleWorkGroupDisbandedInTx(ctx, event); return; }
  if (!isRegisteredHubTriggerEvent(event.triggerEvent)) {
    throw new Error(`Unregistered hub trigger event "${String(event.triggerEvent)}"`);
  }
  applyBusinessTriggerInTx(ctx, {
    layer: event.layer, triggerEvent: event.triggerEvent, projectId: event.projectId,
    workGroupId: event.workGroupId, issueNumber: event.issueNumber,
    subjectKey: event.subjectKey ?? event.eventId, payload: event.payload,
  });
}

export interface ProcessLoopResult {
  readonly processedEvents: number;
  readonly haltedEvents: number;
  readonly processedWatermarks: number;
  readonly emittedAlerts: readonly HubAlert[];
  readonly droppedInboxEntries: readonly InboxDropAuditEntry[];
}

function runSingleEventTx(params: {
  readonly hubStore: HubStoragePort;
  readonly makeCtx: () => SyncStepContext;
  readonly event: StoredHubEvent;
  readonly nowIso: string;
  readonly testSabotage: HubTestSabotage | undefined;
}): void {
  if (runSabotagedEventTxIfMatched(params)) return;
  if (params.testSabotage?.splitProcessingTx === true) {
    params.hubStore.runSyncTx(() => { params.hubStore.markEventProcessed(params.event.eventSeq, params.nowIso); });
    params.hubStore.runSyncTx(() => { executeEventBodyInTx(params.makeCtx(), params.event); });
    return;
  }
  params.hubStore.runSyncTx(() => {
    executeEventBodyInTx(params.makeCtx(), params.event);
    params.hubStore.markEventProcessed(params.event.eventSeq, params.nowIso);
  });
}

function drainSingleQueueSync(params: {
  readonly hubStore: HubStoragePort;
  readonly stateWriter: HubStateWritePort;
  readonly queueKey: string;
  readonly makeCtx: () => SyncStepContext;
  readonly nowIso: string;
  readonly testSabotage: HubTestSabotage | undefined;
  readonly emittedAlerts: HubAlert[];
}): { readonly processed: number; readonly halted: number } {
  let processed = 0;
  for (;;) {
    const next = pickNextRunnableEvent(params.hubStore, params.queueKey);
    if (next === null) return { processed, halted: 0 };
    try {
      runSingleEventTx({
        hubStore: params.hubStore, makeCtx: params.makeCtx, event: next,
        nowIso: params.nowIso, testSabotage: params.testSabotage,
      });
      processed += 1;
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "SimulatedProcessKillError") throw err;
      const errorCode = err instanceof Error ? err.message.slice(0, 120) : "sync_tx_error";
      params.emittedAlerts.push(haltQueueAfterSyncError(params.hubStore, params.stateWriter, next, errorCode, params.nowIso));
      return { processed, halted: 1 };
    }
  }
}

export function runHubProcessingLoopSync(params: {
  readonly hubStore: HubStoragePort;
  readonly stateWriter: HubStateWritePort;
  readonly rules: readonly HubTransitionRule[];
  readonly limits: HubLimitsConfig;
  readonly nowIso: string;
  readonly onRuleAppliedInTx?: HubRuleAppliedCallback;
  readonly effectHandlers?: HubRuleEffectHandlers;
  readonly fastLaneAutoMergeEnabled?: boolean;
  readonly testSabotage?: HubTestSabotage;
}): ProcessLoopResult {
  const emittedAlerts: HubAlert[] = [];
  const droppedInboxEntries: InboxDropAuditEntry[] = [];
  const makeCtx = (): SyncStepContext => ({
    hubStore: params.hubStore, stateWriter: params.stateWriter, rules: params.rules, limits: params.limits,
    nowIso: params.nowIso, emittedAlerts, droppedInboxEntries,
    ...(params.onRuleAppliedInTx !== undefined ? { onRuleAppliedInTx: params.onRuleAppliedInTx } : {}),
    ...(params.effectHandlers !== undefined ? { effectHandlers: params.effectHandlers } : {}),
    ...(params.fastLaneAutoMergeEnabled !== undefined
      ? { fastLaneAutoMergeEnabled: params.fastLaneAutoMergeEnabled }
      : {}),
    ...(params.testSabotage !== undefined ? { testSabotage: params.testSabotage } : {}),
  });
  const processedWatermarks = processUnprocessedWatermarksSync(params.hubStore, makeCtx);
  let processedEvents = 0;
  let haltedEvents = 0;

  for (let pass = 0; pass < 8; pass += 1) {
    let passProcessed = 0;
    for (const queueKey of params.hubStore.listPendingQueueKeys()) {
      const res = drainSingleQueueSync({ hubStore: params.hubStore, stateWriter: params.stateWriter, queueKey, makeCtx, nowIso: params.nowIso, testSabotage: params.testSabotage, emittedAlerts });
      passProcessed += res.processed; processedEvents += res.processed; haltedEvents += res.halted;
    }
    if (passProcessed === 0) break;
  }
  return { processedEvents, haltedEvents, processedWatermarks, emittedAlerts, droppedInboxEntries };
}
