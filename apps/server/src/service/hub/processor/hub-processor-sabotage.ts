import { AgentStatusSchema } from "@orca-board/contract";
import { z } from "zod";
import type { HubStoragePort, StoredHubEvent } from "../../../adapters/sqlite-hub-types.ts";
import { evaluateStuckFacts } from "../hub-alarm-eval.ts";
import type { HubTestSabotage } from "../hub-service-types.ts";
import { buildRuleScopeKey, buildWakeLockKey, isRegisteredHubTriggerEvent, matchHubRules } from "../hub-wake-rules.ts";
import { applyBusinessTriggerInTx, type BusinessTriggerParams, type SyncStepContext } from "./hub-processor-rules.ts";
import {
  readCurrentEntityState,
  readCurrentWorkGroupTrack,
  restoreHaltedEntitiesAfterResetInTx,
  writeEntityStateInTx,
} from "./hub-processor-state.ts";

export const AlarmProbePayloadSchema = z.object({
  alarmKey: z.string().min(1),
  generation: z.number().int().min(1),
  checkedAt: z.string().min(1),
  facts: z.object({
    status: z.union([AgentStatusSchema, z.literal("missing")]),
    statusChangedAtMs: z.number().int().nonnegative().nullable(),
    processAlive: z.boolean(),
    screenDigest: z.string().nullable(),
    conversationLastWriteMs: z.number().int().nonnegative().nullable(),
  }),
});

export const BreakerResetPayloadSchema = z.object({
  roleSlotKey: z.string().min(1),
  extendTimeoutMs: z.number().int().min(1).optional(),
  resetRuleScopeKeys: z.array(z.string()).optional(),
});

function runSplitAlarmFireTx(
  hubStore: HubStoragePort,
  makeCtx: () => SyncStepContext,
  event: StoredHubEvent,
  nowIso: string,
): boolean {
  const parsed = AlarmProbePayloadSchema.parse(event.payload);
  const alarm = hubStore.getAlarm(parsed.alarmKey);
  if (alarm === null || alarm.state !== "armed" || alarm.generation !== parsed.generation) return false;
  if (evaluateStuckFacts(alarm, parsed.facts, Date.parse(parsed.checkedAt)) !== "suspected_stuck") return false;
  const fired = hubStore.runSyncTx(() => {
    const updated = hubStore.updateAlarmStateCas({
      alarmKey: alarm.alarmKey, expectedGeneration: alarm.generation,
      nextState: "fired", firedAt: parsed.checkedAt, nowIso,
    });
    hubStore.markEventProcessed(event.eventSeq, nowIso);
    return updated;
  });
  if (fired !== null) {
    hubStore.runSyncTx(() => {
      applyBusinessTriggerInTx(makeCtx(), {
        layer: event.layer, triggerEvent: "alarm_fact_check_stuck",
        projectId: alarm.projectId, workGroupId: alarm.workGroupId, issueNumber: alarm.issueNumber,
        subjectKey: `${alarm.alarmKey}:${alarm.dueAt}`,
        payload: { alarmKey: alarm.alarmKey, stuckRoleSlotKey: alarm.roleSlotKey, checkedAt: parsed.checkedAt, verdict: "suspected_stuck" },
      });
    });
  }
  return true;
}

function runSplitBreakerResetTx(
  hubStore: HubStoragePort,
  makeCtx: () => SyncStepContext,
  event: StoredHubEvent,
  nowIso: string,
): boolean {
  const parsed = BreakerResetPayloadSchema.parse(event.payload);
  const restoredRole = hubStore.runSyncTx(() => {
    const role = hubStore.getRole(parsed.roleSlotKey);
    const updated = role === null ? null : hubStore.upsertRole({
      ...role, desiredState: "running", startedAt: nowIso,
      timeoutAt: new Date(Date.parse(nowIso) + (parsed.extendTimeoutMs ?? makeCtx().limits.roleTimeoutMs)).toISOString(),
      wakeCount: 0, bypassTurnCount: 0, expectedHubTurns: 0, activeHubTurn: false,
      trippedReason: null, trippedAt: null, actionRetryCount: 0, nextActionRetryAt: null, updatedAt: nowIso,
    });
    hubStore.markEventProcessed(event.eventSeq, nowIso);
    return updated;
  });
  hubStore.runSyncTx(() => {
    hubStore.unparkInboxForSlot(parsed.roleSlotKey);
    if (restoredRole !== null) restoreHaltedEntitiesAfterResetInTx(makeCtx(), restoredRole);
    for (const scopeKey of parsed.resetRuleScopeKeys ?? []) hubStore.resetRuleTriggerCounts(scopeKey);
  });
  return true;
}

function runSplitStateWriteTx(
  hubStore: HubStoragePort,
  makeCtx: () => SyncStepContext,
  event: StoredHubEvent,
  nowIso: string,
): boolean {
  if (event.payload["__injectSyncError"] === true || !isRegisteredHubTriggerEvent(event.triggerEvent)) return false;
  const triggerParams: BusinessTriggerParams = {
    layer: event.layer, triggerEvent: event.triggerEvent, projectId: event.projectId,
    workGroupId: event.workGroupId, issueNumber: event.issueNumber,
    subjectKey: event.subjectKey ?? event.eventId, payload: event.payload,
  };
  const preState = readCurrentEntityState(hubStore, triggerParams);
  if (preState === null) return false;
  const ctx = makeCtx();
  const track = readCurrentWorkGroupTrack(hubStore, triggerParams);
  const stateChangingRule = matchHubRules(ctx.rules, triggerParams.layer, preState, triggerParams.triggerEvent, track)
    .find((rule) => {
      if (rule.toState === preState || rule.targetRole === null || rule.promptTemplateKey === null) return false;
      const scopeKey = buildRuleScopeKey({
        scope: rule.counterScope, projectId: triggerParams.projectId,
        workGroupId: triggerParams.workGroupId, issueNumber: triggerParams.issueNumber, targetRole: rule.targetRole,
      });
      const lockKey = buildWakeLockKey({ ruleId: rule.ruleId, scopeKey, subjectKey: triggerParams.subjectKey });
      if (hubStore.hasWakeLock(lockKey)) return false;
      return rule.maxTriggerCount === null || hubStore.getRuleTriggerCount(scopeKey, rule.ruleId) < rule.maxTriggerCount;
    });
  if (stateChangingRule === undefined) return false;
  // Step 1 (sabotaged): commit state transition via stateWriter OUTSIDE hubStore.runSyncTx.
  // If stateWriter is crash-wrapped, a SIGKILL can land right here before Step 2 writes the wake inbox.
  writeEntityStateInTx(ctx, triggerParams, stateChangingRule.toState);
  hubStore.runSyncTx(() => {
    applyBusinessTriggerInTx(makeCtx(), triggerParams, preState);
    hubStore.markEventProcessed(event.eventSeq, nowIso);
  });
  return true;
}

/**
 * Test-only sabotage runners used by permanent mutation self-tests (N1/N2/N4)
 * to verify mid-transaction SIGKILL catches split transactions & unwrapped stateWriter.
 */
export function runSabotagedEventTxIfMatched(params: {
  readonly hubStore: HubStoragePort;
  readonly makeCtx: () => SyncStepContext;
  readonly event: StoredHubEvent;
  readonly nowIso: string;
  readonly testSabotage: HubTestSabotage | undefined;
}): boolean {
  if (params.testSabotage?.splitStateWriteTx === true) {
    return runSplitStateWriteTx(params.hubStore, params.makeCtx, params.event, params.nowIso);
  }
  if (params.testSabotage?.splitAlarmFireTx === true && params.event.triggerEvent === "alarm_fact_check_result") {
    return runSplitAlarmFireTx(params.hubStore, params.makeCtx, params.event, params.nowIso);
  }
  if (params.testSabotage?.splitBreakerResetTx === true && params.event.triggerEvent === "owner_breaker_reset") {
    return runSplitBreakerResetTx(params.hubStore, params.makeCtx, params.event, params.nowIso);
  }
  return false;
}
