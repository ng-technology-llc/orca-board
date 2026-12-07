import { AgentStatusSchema } from "@orca-board/contract";
import { z } from "zod";
import type { HubStoragePort, StoredHubEvent } from "../../adapters/sqlite-hub-types.ts";
import { evaluateStuckFacts } from "./hub-alarm-eval.ts";
import { applyBusinessTriggerInTx, type SyncStepContext } from "./hub-processor-rules.ts";
import { restoreHaltedEntitiesAfterResetInTx } from "./hub-processor-state.ts";
import type { HubTestSabotage } from "./hub-service-types.ts";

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

/**
 * Test-only sabotage runners used by permanent mutation self-tests (N1/N2)
 * to verify mid-transaction SIGKILL catches split alarm-fire & breaker-reset transactions.
 */
export function runSabotagedEventTxIfMatched(params: {
  readonly hubStore: HubStoragePort;
  readonly makeCtx: () => SyncStepContext;
  readonly event: StoredHubEvent;
  readonly nowIso: string;
  readonly testSabotage: HubTestSabotage | undefined;
}): boolean {
  if (params.testSabotage?.splitAlarmFireTx === true && params.event.triggerEvent === "alarm_fact_check_result") {
    return runSplitAlarmFireTx(params.hubStore, params.makeCtx, params.event, params.nowIso);
  }
  if (params.testSabotage?.splitBreakerResetTx === true && params.event.triggerEvent === "owner_breaker_reset") {
    return runSplitBreakerResetTx(params.hubStore, params.makeCtx, params.event, params.nowIso);
  }
  return false;
}
