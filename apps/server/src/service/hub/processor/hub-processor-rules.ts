import { randomBytes } from "node:crypto";
import {
  HubAlertIdSchema,
  type CircuitBreakerReason,
  type HubAlert,
  type ProjectId,
  type RoleKind,
  type WorkGroupId,
  type WorkGroupTrack,
} from "@orca-board/contract";
import type { HubRuleLayer, StoredHubRole } from "../../../adapters/sqlite-hub-types.ts";
import {
  extractCommitShaForFact,
  shouldRecordKnownFact,
} from "../facts/hub-known-fact-rules.ts";
import { transitionRolePhaseInTx } from "../hub-role-state.ts";
import type { HubEntityState, HubTransitionRule } from "../hub-types.ts";
import { buildRoleSlotKey, buildRuleScopeKey, buildWakeLockKey, matchHubRules } from "../hub-wake-rules.ts";
import {
  applyAlsoTransitionWorkGroupInTx,
  applyCounterGroupCapTransitionInTx,
  applyRuleEffectsInTx,
  notifyRuleAppliedInTx,
} from "./hub-processor-effects.ts";
import {
  buildFactScopeKey,
  factCategoryForEvent,
  haltEntitiesForTrippedRoleInTx,
  isKnownFactValidForEntity,
  isTriggerValidForEntity,
  readCurrentEntityState,
  readCurrentEntityStateEpoch,
  readCurrentWorkGroupTrack,
  syncSubTaskRefInTx,
  writeEntityStateInTx,
  type BusinessTriggerParams,
  type SyncStepContext,
} from "./hub-processor-state.ts";

export type { BusinessTriggerParams, SyncStepContext };

export function createHubAlertId(): HubAlert["alertId"] {
  return HubAlertIdSchema.parse(`alt:${randomBytes(9).toString("hex")}`);
}

function ensureRoleSlotInTx(
  ctx: SyncStepContext,
  params: {
    readonly roleSlotKey: string;
    readonly projectId: ProjectId;
    readonly workGroupId: WorkGroupId | null;
    readonly issueNumber: number | null;
    readonly role: RoleKind;
  },
): StoredHubRole {
  const existing = ctx.hubStore.getRole(params.roleSlotKey);
  if (existing !== null) return existing;
  const timeoutAt = new Date(Date.parse(ctx.nowIso) + ctx.limits.roleTimeoutMs).toISOString();
  return ctx.hubStore.upsertRole({
    roleSlotKey: params.roleSlotKey, projectId: params.projectId, workGroupId: params.workGroupId,
    issueNumber: params.issueNumber, role: params.role, agentId: null, terminalId: null,
    desiredState: "running", confirmedState: "stopped", startedAt: ctx.nowIso, timeoutAt,
    wakeCount: 0, maxWakeCount: ctx.limits.maxWakesPerRole, bypassTurnCount: 0,
    maxBypassTurnCount: ctx.limits.maxBypassTurnsPerRole, lastObservedTurn: 0, expectedHubTurns: 0,
    activeHubTurn: false, trippedReason: null, trippedAt: null, actionRetryCount: 0,
    nextActionRetryAt: null, updatedAt: ctx.nowIso,
  });
}

export function tripRoleSlotInTx(
  ctx: SyncStepContext,
  params: {
    readonly roleSlotKey: string;
    readonly projectId: ProjectId;
    readonly workGroupId: WorkGroupId | null;
    readonly issueNumber: number | null;
    readonly role: RoleKind;
    readonly reason: CircuitBreakerReason;
    readonly count: number;
    readonly limit: number;
  },
): StoredHubRole {
  const current = ensureRoleSlotInTx(ctx, params);
  const updated = transitionRolePhaseInTx({
    hubStore: ctx.hubStore, role: current, desiredState: "stopped", activeHubTurn: false,
    trippedReason: params.reason, trippedAt: current.trippedAt ?? ctx.nowIso, nowIso: ctx.nowIso,
  });
  ctx.hubStore.cancelAlarmsForSlot(params.roleSlotKey, ctx.nowIso);
  ctx.hubStore.parkPendingInboxForSlot(params.roleSlotKey);
  haltEntitiesForTrippedRoleInTx(ctx, {
    projectId: params.projectId, workGroupId: params.workGroupId,
    issueNumber: params.issueNumber, reason: params.reason,
  });
  const alert: HubAlert = {
    alertId: createHubAlertId(), kind: "circuit_breaker_tripped", severity: "critical",
    projectId: params.projectId, workGroupId: params.workGroupId, issueNumber: params.issueNumber,
    agentId: updated.agentId, createdAt: ctx.nowIso, resolvedAt: null,
    params: { reason: params.reason, count: params.count, limit: params.limit },
  };
  ctx.hubStore.saveHubAlert(alert);
  ctx.emittedAlerts.push(alert);
  return updated;
}

function tripCapForRuleInTx(
  ctx: SyncStepContext,
  rule: HubTransitionRule,
  params: BusinessTriggerParams,
  count: number,
  limit: number,
): void {
  const reason: CircuitBreakerReason =
    rule.triggerEvent === "alarm_fact_check_stuck" ? "stuck_after_restart" : "rework_limit";
  if (rule.targetRole !== null) {
    const slotKey = buildRoleSlotKey({
      projectId: params.projectId, workGroupId: params.workGroupId,
      issueNumber: params.issueNumber, role: rule.targetRole,
    });
    tripRoleSlotInTx(ctx, {
      roleSlotKey: slotKey, projectId: params.projectId, workGroupId: params.workGroupId,
      issueNumber: params.issueNumber, role: rule.targetRole, reason, count, limit,
    });
  }
  const stuckSlot = params.payload["stuckRoleSlotKey"];
  if (typeof stuckSlot === "string" && stuckSlot.length > 0) {
    const stuckRole = ctx.hubStore.getRole(stuckSlot);
    if (stuckRole !== null && stuckRole.trippedReason === null) {
      tripRoleSlotInTx(ctx, {
        roleSlotKey: stuckSlot, projectId: stuckRole.projectId, workGroupId: stuckRole.workGroupId,
        issueNumber: stuckRole.issueNumber, role: stuckRole.role, reason, count, limit,
      });
    }
  }
}

function checkAndIncrementCountersInTx(params: {
  readonly ctx: SyncStepContext;
  readonly rule: HubTransitionRule;
  readonly trigger: BusinessTriggerParams;
  readonly fromState: HubEntityState;
  readonly lockKey: string;
  readonly scopeKey: string;
}): { readonly kind: "proceed" } | { readonly kind: "done"; readonly nextState: HubEntityState | null } {
  const { ctx, rule, trigger, fromState, lockKey, scopeKey } = params;
  const skipBreaker = ctx.testSabotage?.skipCircuitBreaker === true;
  if (rule.counterGroup !== undefined) {
    const cg = rule.counterGroup;
    const groupScopeKey = buildRuleScopeKey({
      scope: cg.scope, projectId: trigger.projectId, workGroupId: trigger.workGroupId,
      issueNumber: trigger.issueNumber, targetRole: rule.targetRole,
    });
    const groupCount = ctx.hubStore.getCounterGroupTriggerCount(groupScopeKey, cg.groupKey);
    if (!skipBreaker && groupCount >= cg.maxTriggers) {
      if (cg.onCapReached === "trip_breaker") {
        tripCapForRuleInTx(ctx, rule, trigger, groupCount, cg.maxTriggers);
        return { kind: "done", nextState: null };
      }
      return {
        kind: "done",
        nextState: applyCounterGroupCapTransitionInTx({
          ctx, rule, trigger, fromState, lockKey, scopeKey, cap: cg.onCapReached,
        }),
      };
    }
    ctx.hubStore.incrementCounterGroupTriggerCount(groupScopeKey, cg.groupKey, ctx.nowIso);
  }
  if (rule.maxTriggerCount !== null) {
    const currentCount = ctx.hubStore.getRuleTriggerCount(scopeKey, rule.ruleId);
    if (!skipBreaker && currentCount >= rule.maxTriggerCount) {
      tripCapForRuleInTx(ctx, rule, trigger, currentCount, rule.maxTriggerCount);
      return { kind: "done", nextState: null };
    }
    ctx.hubStore.incrementRuleTriggerCount(scopeKey, rule.ruleId, ctx.nowIso);
  }
  return { kind: "proceed" };
}

function applySingleMatchedRuleInTx(
  ctx: SyncStepContext,
  rule: HubTransitionRule,
  fromState: HubEntityState,
  params: BusinessTriggerParams,
): HubEntityState | null {
  const scopeKey = buildRuleScopeKey({
    scope: rule.counterScope, projectId: params.projectId,
    workGroupId: params.workGroupId, issueNumber: params.issueNumber, targetRole: rule.targetRole,
  });
  const lockKey = buildWakeLockKey({ ruleId: rule.ruleId, scopeKey, subjectKey: params.subjectKey });
  if (ctx.hubStore.hasWakeLock(lockKey)) return null;

  const counterResult = checkAndIncrementCountersInTx({ ctx, rule, trigger: params, fromState, lockKey, scopeKey });
  if (counterResult.kind === "done") return counterResult.nextState;

  const slotKey = rule.targetRole !== null
    ? buildRoleSlotKey({
        projectId: params.projectId, workGroupId: params.workGroupId,
        issueNumber: params.issueNumber, role: rule.targetRole,
      })
    : `none:${scopeKey}`;
  ctx.hubStore.insertWakeLock({
    lockKey, ruleId: rule.ruleId, scopeKey, subjectKey: params.subjectKey,
    roleSlotKey: slotKey, createdAt: ctx.nowIso,
  });

  writeEntityStateInTx(ctx, params, rule.toState);
  if (params.layer === "sub_task") {
    applyAlsoTransitionWorkGroupInTx(ctx, params.workGroupId, rule.alsoTransitionWorkGroupTo);
  }
  applyRuleEffectsInTx(ctx, params, rule.effects);
  const entityStateEpoch = readCurrentEntityStateEpoch(ctx.hubStore, params);

  if (rule.targetRole !== null && rule.promptTemplateKey !== null) {
    const role = ensureRoleSlotInTx(ctx, {
      roleSlotKey: slotKey, projectId: params.projectId,
      workGroupId: params.workGroupId, issueNumber: params.issueNumber, role: rule.targetRole,
    });
    const status = role.trippedReason !== null ? "parked" : "pending";
    ctx.hubStore.insertInboxMessage({
      messageId: `msg:${randomBytes(9).toString("hex")}`,
      lockKey, roleSlotKey: slotKey, projectId: params.projectId,
      workGroupId: params.workGroupId, issueNumber: params.issueNumber,
      targetRole: rule.targetRole, ruleId: rule.ruleId, triggerEvent: rule.triggerEvent,
      promptTemplateKey: rule.promptTemplateKey, payload: params.payload, status,
      entityStateEpoch, createdAt: ctx.nowIso,
    });
  }
  notifyRuleAppliedInTx(ctx, {
    rule, layer: params.layer, triggerEvent: params.triggerEvent, projectId: params.projectId,
    workGroupId: params.workGroupId, issueNumber: params.issueNumber, subjectKey: params.subjectKey,
    fromState, toState: rule.toState, capReached: false,
  });
  return rule.toState;
}

const MAX_KNOWN_FACT_CHAIN_HOPS = 8;

function applyMatchedListInTx(
  ctx: SyncStepContext,
  state: HubEntityState,
  params: BusinessTriggerParams,
  track: WorkGroupTrack | undefined,
): HubEntityState {
  let nextState = state;
  for (const rule of matchHubRules(ctx.rules, params.layer, state, params.triggerEvent, track)) {
    const transitioned = applySingleMatchedRuleInTx(ctx, rule, state, params);
    if (transitioned !== null && transitioned !== state) nextState = transitioned;
  }
  return nextState;
}

function replayKnownFactsOnceInTx(
  ctx: SyncStepContext,
  layer: HubRuleLayer,
  state: HubEntityState,
  factScope: string,
  track: WorkGroupTrack | undefined,
): HubEntityState {
  let currentState = state;
  for (const fact of ctx.hubStore.listKnownFactsByScope(factScope)) {
    if (!shouldRecordKnownFact(ctx.rules, layer, fact.factEvent, track)) continue;
    if (!isKnownFactValidForEntity(ctx.hubStore, layer, fact)) continue;
    const transitioned = applyMatchedListInTx(ctx, currentState, {
      layer, triggerEvent: fact.factEvent, projectId: fact.projectId,
      workGroupId: fact.workGroupId, issueNumber: fact.issueNumber,
      subjectKey: fact.subjectKey, payload: fact.payload,
    }, track);
    if (transitioned !== currentState) currentState = transitioned;
  }
  return currentState;
}

export function applyBusinessTriggerInTx(
  ctx: SyncStepContext,
  params: BusinessTriggerParams,
  overrideInitialState?: HubEntityState,
): void {
  syncSubTaskRefInTx(ctx, params);
  const track = readCurrentWorkGroupTrack(ctx.hubStore, params);
  const factScope = buildFactScopeKey(params);
  if (shouldRecordKnownFact(ctx.rules, params.layer, params.triggerEvent, track)) {
    ctx.hubStore.upsertKnownFact({
      scopeKey: factScope,
      factCategory: factCategoryForEvent(params.triggerEvent),
      commitSha: extractCommitShaForFact(params.triggerEvent, params.subjectKey, params.payload),
      factEvent: params.triggerEvent, subjectKey: params.subjectKey,
      projectId: params.projectId, workGroupId: params.workGroupId,
      issueNumber: params.issueNumber, payload: params.payload, observedAt: ctx.nowIso,
    });
  }
  if (params.triggerEvent === "owner_question_answered" && params.workGroupId !== null) {
    ctx.hubStore.resumePausedAlarmsForWorkGroup(params.workGroupId, params.issueNumber, ctx.nowIso);
  }
  let state = overrideInitialState ?? readCurrentEntityState(ctx.hubStore, params);
  if (state === null) return;

  let nextState = isTriggerValidForEntity(ctx.hubStore, params)
    ? applyMatchedListInTx(ctx, state, params, track)
    : state;
  for (let hop = 0; hop < MAX_KNOWN_FACT_CHAIN_HOPS && nextState !== state; hop += 1) {
    state = nextState;
    nextState = replayKnownFactsOnceInTx(ctx, params.layer, state, factScope, track);
  }
}
