import type {
  CircuitBreakerReason,
  HubAlert,
  HubTriggerEvent,
  ProjectId,
  WorkGroupId,
} from "@orca-board/contract";
import {
  SubTaskStateSchema,
  WorkGroupStateSchema,
} from "@orca-board/contract";
import {
  HUB_LIAISON_STATES,
  type HubLiaisonState,
  type HubRuleLayer,
  type HubStoragePort,
  type StoredHubRole,
  type StoredKnownFact,
} from "../../adapters/sqlite-hub-types.ts";
import type { HubTestSabotage } from "./hub-service-types.ts";
import type { HubEntityState, HubLimitsConfig, HubTransitionRule } from "./hub-types.ts";
import { buildRuleScopeKey } from "./hub-wake-rules.ts";

export interface SyncStepContext {
  readonly hubStore: HubStoragePort;
  readonly rules: readonly HubTransitionRule[];
  readonly limits: HubLimitsConfig;
  readonly nowIso: string;
  readonly emittedAlerts: HubAlert[];
  readonly testSabotage?: HubTestSabotage;
}

export interface BusinessTriggerParams {
  readonly layer: HubRuleLayer;
  readonly triggerEvent: HubTriggerEvent;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly subjectKey: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

function isLiaisonState(value: string): value is HubLiaisonState {
  return HUB_LIAISON_STATES.some((s) => s === value);
}

export function factCategoryForEvent(triggerEvent: HubTriggerEvent): string {
  if (triggerEvent === "ci_passed" || triggerEvent === "ci_failed") return "ci_result";
  if (triggerEvent === "pr_merged") return "pr_merge";
  return triggerEvent;
}

function extractShaFromEvent(subjectKey: string, payload: Readonly<Record<string, unknown>>): string | null {
  const fromPayload = payload["headSha"];
  if (typeof fromPayload === "string" && fromPayload.length > 0) return fromPayload;
  const colonIdx = subjectKey.indexOf(":");
  if (colonIdx > 0 && colonIdx + 1 < subjectKey.length) {
    const tail = subjectKey.slice(colonIdx + 1);
    return tail === "no-sha" ? null : tail;
  }
  return null;
}

function extractPrFromEvent(subjectKey: string, payload: Readonly<Record<string, unknown>>): number | null {
  const fromPayload = payload["prNumber"];
  if (typeof fromPayload === "number" && Number.isInteger(fromPayload) && fromPayload >= 1) return fromPayload;
  const colonIdx = subjectKey.indexOf(":");
  if (colonIdx > 0) {
    const pr = Number(subjectKey.slice(0, colonIdx));
    if (Number.isInteger(pr) && pr >= 1) return pr;
  }
  return null;
}

export function syncSubTaskRefInTx(ctx: SyncStepContext, params: BusinessTriggerParams): void {
  if (params.layer !== "sub_task" || params.workGroupId === null || params.issueNumber === null) return;
  if (
    params.triggerEvent !== "worker_completed" &&
    params.triggerEvent !== "ci_passed" &&
    params.triggerEvent !== "ci_failed" &&
    params.triggerEvent !== "pr_merged"
  ) {
    return;
  }
  const st = ctx.hubStore.getSubTask(params.workGroupId, params.issueNumber);
  if (st === null) return;
  const nextSha = extractShaFromEvent(params.subjectKey, params.payload) ?? st.headSha;
  const nextPr = extractPrFromEvent(params.subjectKey, params.payload) ?? st.prNumber;
  if (nextSha !== st.headSha || nextPr !== st.prNumber) {
    ctx.hubStore.upsertSubTask({ ...st, headSha: nextSha, prNumber: nextPr, updatedAt: ctx.nowIso });
  }
}

export function isKnownFactValidForEntity(
  hubStore: HubStoragePort,
  layer: HubRuleLayer,
  fact: StoredKnownFact,
): boolean {
  if (layer !== "sub_task" || fact.factCategory !== "ci_result") return true;
  if (fact.workGroupId === null || fact.issueNumber === null) return true;
  const st = hubStore.getSubTask(fact.workGroupId, fact.issueNumber);
  if (st === null || st.headSha === null) return true;
  const factSha = extractShaFromEvent(fact.subjectKey, fact.payload);
  return factSha === null || factSha === st.headSha;
}

export function readCurrentEntityState(
  hubStore: HubStoragePort,
  params: BusinessTriggerParams,
): HubEntityState | null {
  if (params.layer === "work_group" && params.workGroupId !== null) {
    return hubStore.getWorkGroup(params.workGroupId)?.state ?? null;
  }
  if (params.layer === "sub_task" && params.workGroupId !== null && params.issueNumber !== null) {
    return hubStore.getSubTask(params.workGroupId, params.issueNumber)?.state ?? null;
  }
  if (params.layer === "liaison") {
    return hubStore.getLiaison(params.projectId)?.state ?? "active";
  }
  return null;
}

export function writeEntityStateInTx(
  ctx: SyncStepContext,
  params: BusinessTriggerParams,
  nextState: HubEntityState,
): void {
  if (params.layer === "work_group" && params.workGroupId !== null) {
    const wg = ctx.hubStore.getWorkGroup(params.workGroupId);
    const parsed = WorkGroupStateSchema.safeParse(nextState);
    if (wg !== null && parsed.success && wg.state !== parsed.data) {
      ctx.hubStore.upsertWorkGroup({ ...wg, state: parsed.data, updatedAt: ctx.nowIso });
    }
    return;
  }
  if (params.layer === "sub_task" && params.workGroupId !== null && params.issueNumber !== null) {
    const st = ctx.hubStore.getSubTask(params.workGroupId, params.issueNumber);
    const parsed = SubTaskStateSchema.safeParse(nextState);
    if (st !== null && parsed.success && st.state !== parsed.data) {
      ctx.hubStore.upsertSubTask({ ...st, state: parsed.data, updatedAt: ctx.nowIso });
    }
    return;
  }
  if (params.layer === "liaison" && isLiaisonState(nextState)) {
    const liaison = ctx.hubStore.getLiaison(params.projectId);
    ctx.hubStore.upsertLiaison({
      projectId: params.projectId, state: nextState, preHaltState: liaison?.preHaltState ?? null,
      queueHalted: liaison?.queueHalted ?? false, haltedReason: liaison?.haltedReason ?? null, updatedAt: ctx.nowIso,
    });
  }
}

export function buildFactScopeKey(params: BusinessTriggerParams): string {
  if (params.layer === "sub_task" && params.workGroupId !== null && params.issueNumber !== null) {
    return `st:${params.workGroupId}:${String(params.issueNumber)}`;
  }
  if (params.layer === "work_group" && params.workGroupId !== null) return `wg:${params.workGroupId}`;
  return `proj:${params.projectId}`;
}

function haltWorkGroupEntitiesInTx(
  ctx: SyncStepContext,
  workGroupId: WorkGroupId,
  issueNumber: number | null,
  reason: CircuitBreakerReason,
): void {
  if (issueNumber !== null) {
    const st = ctx.hubStore.getSubTask(workGroupId, issueNumber);
    if (st !== null && st.state !== "halted" && st.state !== "merged") {
      ctx.hubStore.upsertSubTask({
        ...st, state: "halted", preHaltState: st.preHaltState ?? st.state,
        haltedReason: reason, updatedAt: ctx.nowIso,
      });
    }
  }
  const wg = ctx.hubStore.getWorkGroup(workGroupId);
  if (wg !== null && wg.state !== "halted" && wg.state !== "disbanded" && wg.state !== "completed") {
    ctx.hubStore.upsertWorkGroup({
      ...wg, state: "halted", preHaltState: wg.preHaltState ?? wg.state,
      haltedReason: reason, updatedAt: ctx.nowIso,
    });
  }
  for (const r of ctx.hubStore.listRoles()) {
    if (r.workGroupId === workGroupId) ctx.hubStore.parkPendingInboxForSlot(r.roleSlotKey);
  }
}

export function haltEntitiesForTrippedRoleInTx(
  ctx: SyncStepContext,
  params: {
    readonly projectId: ProjectId;
    readonly workGroupId: WorkGroupId | null;
    readonly issueNumber: number | null;
    readonly reason: CircuitBreakerReason;
  },
): void {
  if (params.workGroupId !== null) {
    haltWorkGroupEntitiesInTx(ctx, params.workGroupId, params.issueNumber, params.reason);
    return;
  }
  const liaison = ctx.hubStore.getLiaison(params.projectId);
  if (liaison !== null && liaison.state !== "halted") {
    ctx.hubStore.upsertLiaison({
      ...liaison, state: "halted", preHaltState: liaison.preHaltState ?? liaison.state,
      haltedReason: params.reason, updatedAt: ctx.nowIso,
    });
  }
}

function restoreWorkGroupEntitiesInTx(
  ctx: SyncStepContext,
  workGroupId: WorkGroupId,
  allRoles: readonly StoredHubRole[],
): void {
  if (allRoles.some((r) => r.workGroupId === workGroupId && r.trippedReason !== null)) return;
  const wg = ctx.hubStore.getWorkGroup(workGroupId);
  if (wg !== null && wg.state === "halted" && wg.preHaltState !== null) {
    ctx.hubStore.upsertWorkGroup({
      ...wg, state: wg.preHaltState, preHaltState: null, haltedReason: null, updatedAt: ctx.nowIso,
    });
  }
  for (const st of ctx.hubStore.listSubTasks(workGroupId)) {
    if (st.state === "halted" && st.preHaltState !== null) {
      ctx.hubStore.upsertSubTask({
        ...st, state: st.preHaltState, preHaltState: null, haltedReason: null, updatedAt: ctx.nowIso,
      });
    }
  }
  for (const r of allRoles) {
    if (r.workGroupId === workGroupId && r.trippedReason === null) {
      ctx.hubStore.unparkInboxForSlot(r.roleSlotKey);
    }
  }
}

export function restoreHaltedEntitiesAfterResetInTx(ctx: SyncStepContext, role: StoredHubRole): void {
  const allRoles = ctx.hubStore.listRoles();
  if (role.workGroupId !== null) {
    restoreWorkGroupEntitiesInTx(ctx, role.workGroupId, allRoles);
    return;
  }
  if (allRoles.some((r) => r.projectId === role.projectId && r.workGroupId === null && r.trippedReason !== null)) return;
  const liaison = ctx.hubStore.getLiaison(role.projectId);
  if (liaison !== null && liaison.state === "halted" && liaison.preHaltState !== null) {
    ctx.hubStore.upsertLiaison({
      ...liaison, state: liaison.preHaltState, preHaltState: null, haltedReason: null, updatedAt: ctx.nowIso,
    });
  }
}

export function appendManagedRoleLostEventInTx(params: {
  readonly hubStore: HubStoragePort;
  readonly role: StoredHubRole;
  readonly dedupKey: string;
  readonly nowIso: string;
}): void {
  const { hubStore, role, dedupKey, nowIso } = params;
  const eventId = `lost:${role.roleSlotKey}:${dedupKey}`;
  hubStore.appendEvent({
    eventId, sourceKey: eventId,
    queueKey: role.workGroupId !== null ? `wg:${role.workGroupId}` : `proj:${role.projectId}`,
    layer: role.workGroupId !== null ? "work_group" : "liaison",
    triggerEvent: "managed_role_lost", projectId: role.projectId,
    workGroupId: role.workGroupId, issueNumber: role.issueNumber,
    subjectKey: role.roleSlotKey,
    payload: { roleSlotKey: role.roleSlotKey, agentId: role.agentId },
    createdAt: nowIso,
  });
}

export function defaultResetScopesForRole(role: StoredHubRole): readonly string[] {
  const base = { projectId: role.projectId, workGroupId: role.workGroupId, issueNumber: role.issueNumber, targetRole: role.role };
  const scopes = [buildRuleScopeKey({ scope: "role_slot", ...base })];
  if (role.workGroupId !== null) {
    scopes.push(buildRuleScopeKey({ scope: "work_group", ...base }));
    if (role.issueNumber !== null) scopes.push(buildRuleScopeKey({ scope: "sub_task", ...base }));
  } else {
    scopes.push(buildRuleScopeKey({ scope: "project", ...base }));
  }
  return scopes;
}

export function confirmWakeDeliveredInTx(params: {
  readonly hubStore: HubStoragePort;
  readonly roleSlotKey: string;
  readonly wakeId: string;
  readonly nowDate: Date;
}): number {
  const nowIso = params.nowDate.toISOString();
  const nowMs = params.nowDate.getTime();
  return params.hubStore.runSyncTx(() => {
    const delivered = params.hubStore.markInboxDeliveredByWakeId(params.wakeId, nowIso);
    const latest = params.hubStore.getRole(params.roleSlotKey);
    if (latest !== null) {
      params.hubStore.upsertRole({
        ...latest,
        activeHubTurn: latest.expectedHubTurns > 0 ? true : latest.activeHubTurn,
        actionRetryCount: 0,
        nextActionRetryAt: null,
        updatedAt: nowIso,
      });
    }
    for (const alarm of params.hubStore.listAlarmsForSlot(params.roleSlotKey)) {
      if (alarm.state === "cancelled") continue;
      params.hubStore.updateAlarmStateCas({
        alarmKey: alarm.alarmKey, expectedGeneration: alarm.generation, nextState: "armed",
        dueAt: new Date(nowMs + alarm.durationMs).toISOString(),
        baselineStatusChangedMs: nowMs, nowIso,
      });
    }
    return delivered;
  });
}
