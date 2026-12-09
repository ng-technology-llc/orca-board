import { WorkGroupStateSchema, type RoleKind, type WorkGroupId, type WorkGroupState } from "@orca-board/contract";
import type {
  HubEntityState,
  HubRuleAppliedEvent,
  HubRuleCounterGroupCapTransition,
  HubRuleEffect,
  HubTransitionRule,
} from "../hub-types.ts";
import { buildRoleSlotKey } from "../hub-wake-rules.ts";
import { writeEntityStateInTx, type BusinessTriggerParams, type SyncStepContext } from "./hub-processor-state.ts";

function slotKeyForRole(params: BusinessTriggerParams, role: RoleKind): string {
  return buildRoleSlotKey({
    projectId: params.projectId,
    workGroupId: params.workGroupId,
    issueNumber: params.issueNumber,
    role,
  });
}

function cancelAlarmsForWorkGroupInTx(ctx: SyncStepContext, workGroupId: WorkGroupId): void {
  const cancelledSlots = new Set<string>();
  for (const role of ctx.hubStore.listRoles()) {
    if (role.workGroupId !== workGroupId) continue;
    cancelledSlots.add(role.roleSlotKey);
    ctx.hubStore.cancelAlarmsForSlot(role.roleSlotKey, ctx.nowIso);
  }
  for (const alarm of ctx.hubStore.listAllAlarms()) {
    if (alarm.workGroupId === workGroupId && alarm.state !== "cancelled" && !cancelledSlots.has(alarm.roleSlotKey)) {
      ctx.hubStore.cancelAlarm(alarm.alarmKey, ctx.nowIso);
    }
  }
}

function applyArmAlarmEffectInTx(ctx: SyncStepContext, params: BusinessTriggerParams, role: RoleKind): void {
  const slotKey = slotKeyForRole(params, role);
  const nowMs = Date.parse(ctx.nowIso);
  const durationMs = ctx.limits.stuckAlarmMs;
  ctx.hubStore.upsertArmedAlarm({
    alarmKey: `alarm:slot:${slotKey}`,
    layer: params.layer,
    projectId: params.projectId,
    workGroupId: params.workGroupId,
    issueNumber: params.issueNumber,
    roleSlotKey: slotKey,
    armedAt: ctx.nowIso,
    dueAt: new Date(nowMs + durationMs).toISOString(),
    durationMs,
    baselineStatusChangedMs: nowMs,
    baselineScreenDigest: null,
    baselineConversationWriteMs: null,
    updatedAt: ctx.nowIso,
  });
}

function applyDesiredActionEffectInTx(
  ctx: SyncStepContext,
  params: BusinessTriggerParams,
  action: Extract<HubRuleEffect, { readonly kind: "set_desired_action" }>["action"],
): void {
  if (params.layer !== "sub_task" || params.workGroupId === null || params.issueNumber === null) return;
  const st = ctx.hubStore.getSubTask(params.workGroupId, params.issueNumber);
  if (st !== null && st.desiredAction !== action) {
    ctx.stateWriter.updateSubTask({ ...st, desiredAction: action, updatedAt: ctx.nowIso });
  }
}

function applyRotateRoleSlotEffectInTx(
  ctx: SyncStepContext,
  params: BusinessTriggerParams,
  effect: Extract<HubRuleEffect, { readonly kind: "rotate_role_slot" }>,
): void {
  const handler = ctx.effectHandlers?.rotateRoleSlotInTx;
  if (handler === undefined) {
    throw new Error("rotate_role_slot effect invoked without registered rotateRoleSlotInTx handler");
  }
  handler({
    roleSlotKey: slotKeyForRole(params, effect.role),
    projectId: params.projectId,
    workGroupId: params.workGroupId,
    issueNumber: params.issueNumber,
    role: effect.role,
    desiredState: effect.desiredState,
    ...(effect.spawnReason !== undefined ? { spawnReason: effect.spawnReason } : {}),
    nowIso: ctx.nowIso,
  });
}

function applyReleaseScopeLockEffectInTx(ctx: SyncStepContext, params: BusinessTriggerParams): void {
  const handler = ctx.effectHandlers?.releaseScopeLockAndPromoteInTx;
  if (handler === undefined) {
    throw new Error("release_scope_lock_and_promote effect invoked without registered handler");
  }
  if (params.workGroupId === null) return;
  handler({ projectId: params.projectId, workGroupId: params.workGroupId, nowIso: ctx.nowIso });
}

function applySingleRuleEffectInTx(
  ctx: SyncStepContext,
  params: BusinessTriggerParams,
  effect: HubRuleEffect,
): void {
  switch (effect.kind) {
    case "arm_alarm":
      applyArmAlarmEffectInTx(ctx, params, effect.role);
      return;
    case "cancel_alarms":
      if (effect.target === "work_group") {
        if (params.workGroupId !== null) cancelAlarmsForWorkGroupInTx(ctx, params.workGroupId);
      } else {
        ctx.hubStore.cancelAlarmsForSlot(slotKeyForRole(params, effect.role), ctx.nowIso);
      }
      return;
    case "set_desired_action":
      applyDesiredActionEffectInTx(ctx, params, effect.action);
      return;
    case "rotate_role_slot":
      applyRotateRoleSlotEffectInTx(ctx, params, effect);
      return;
    case "release_scope_lock_and_promote":
      applyReleaseScopeLockEffectInTx(ctx, params);
      return;
  }
}

export function applyRuleEffectsInTx(
  ctx: SyncStepContext,
  params: BusinessTriggerParams,
  effects: readonly HubRuleEffect[] | undefined,
): void {
  if (effects === undefined || effects.length === 0) return;
  for (const effect of effects) applySingleRuleEffectInTx(ctx, params, effect);
}

export function applyAlsoTransitionWorkGroupInTx(
  ctx: SyncStepContext,
  workGroupId: WorkGroupId | null,
  targetState: WorkGroupState | undefined,
): void {
  if (workGroupId === null || targetState === undefined) return;
  const wg = ctx.hubStore.getWorkGroup(workGroupId);
  const parsed = WorkGroupStateSchema.safeParse(targetState);
  if (wg !== null && parsed.success && wg.state !== parsed.data) {
    ctx.stateWriter.updateWorkGroup({ ...wg, state: parsed.data, stateEpoch: wg.stateEpoch + 1, updatedAt: ctx.nowIso });
  }
}

export function notifyRuleAppliedInTx(ctx: SyncStepContext, event: HubRuleAppliedEvent): void {
  ctx.onRuleAppliedInTx?.(event);
}

export function applyCounterGroupCapTransitionInTx(params: {
  readonly ctx: SyncStepContext;
  readonly rule: HubTransitionRule;
  readonly trigger: BusinessTriggerParams;
  readonly fromState: HubEntityState;
  readonly lockKey: string;
  readonly scopeKey: string;
  readonly cap: HubRuleCounterGroupCapTransition;
}): HubEntityState {
  const { ctx, rule, trigger, fromState, lockKey, scopeKey, cap } = params;
  ctx.hubStore.insertWakeLock({
    lockKey, ruleId: rule.ruleId, scopeKey, subjectKey: trigger.subjectKey,
    roleSlotKey: `none:${scopeKey}`, createdAt: ctx.nowIso,
  });
  writeEntityStateInTx(ctx, trigger, cap.toState);
  if (trigger.layer === "sub_task") {
    applyAlsoTransitionWorkGroupInTx(ctx, trigger.workGroupId, cap.alsoTransitionWorkGroupTo);
  }
  applyRuleEffectsInTx(ctx, trigger, cap.effects);
  notifyRuleAppliedInTx(ctx, {
    rule, layer: trigger.layer, triggerEvent: trigger.triggerEvent, projectId: trigger.projectId,
    workGroupId: trigger.workGroupId, issueNumber: trigger.issueNumber, subjectKey: trigger.subjectKey,
    fromState, toState: cap.toState, capReached: true,
  });
  return cap.toState;
}
