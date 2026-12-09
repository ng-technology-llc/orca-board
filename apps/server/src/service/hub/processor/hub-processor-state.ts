import type {
  CircuitBreakerReason,
  HubAlert,
  HubTriggerEvent,
  ProjectId,
  SubTaskState,
  WorkGroupId,
  WorkGroupTrack,
} from "@orca-board/contract";
import {
  SubTaskStateSchema,
  WorkGroupStateSchema,
} from "@orca-board/contract";
import type { HubStateWritePort } from "../../../adapters/sqlite-hub-state-writer.ts";
import {
  HUB_LIAISON_STATES,
  type HubLiaisonState,
  type HubRuleLayer,
  type HubStoragePort,
  type StoredHubRole,
  type StoredKnownFact,
} from "../../../adapters/sqlite-hub-types.ts";
import {
  extractCommitShaForFact,
  extractPrFromEvent,
  extractShaFromEvent,
  factCategoryForEvent,
  isCommitFactMatchingHeadSha,
  isCommitScopedFactEvent,
  isWorkerCompletableSubTaskState,
} from "../facts/hub-known-fact-rules.ts";
import type { InboxDropAuditEntry } from "../hub-inbox-validity.ts";
import type { HubTestSabotage } from "../hub-service-types.ts";
import type {
  HubEntityState,
  HubLimitsConfig,
  HubRuleAppliedCallback,
  HubRuleEffectHandlers,
  HubTransitionRule,
} from "../hub-types.ts";
import {
  closeWorkGroupForDisbandedInTx,
  closeWorkGroupForNonBreakerTerminalInTx,
  isNonBreakerTerminalWorkGroupState,
} from "./hub-terminal-closure.ts";

export interface SyncStepContext {
  readonly hubStore: HubStoragePort;
  readonly stateWriter: HubStateWritePort;
  readonly rules: readonly HubTransitionRule[];
  readonly limits: HubLimitsConfig;
  readonly nowIso: string;
  readonly emittedAlerts: HubAlert[];
  readonly droppedInboxEntries?: InboxDropAuditEntry[];
  readonly onRuleAppliedInTx?: HubRuleAppliedCallback;
  readonly effectHandlers?: HubRuleEffectHandlers;
  readonly fastLaneAutoMergeEnabled?: boolean;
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

export { factCategoryForEvent };

export function syncSubTaskRefInTx(ctx: SyncStepContext, params: BusinessTriggerParams): void {
  if (params.layer !== "sub_task" || params.workGroupId === null || params.issueNumber === null) return;
  if (params.triggerEvent !== "worker_completed") return;
  const st = ctx.hubStore.getSubTask(params.workGroupId, params.issueNumber);
  if (st === null || !isWorkerCompletableSubTaskState(st.state)) return;
  const nextSha = extractShaFromEvent(params.subjectKey, params.payload) ?? st.headSha;
  const nextPr = extractPrFromEvent(params.subjectKey, params.payload) ?? st.prNumber;
  if (nextSha !== st.headSha || nextPr !== st.prNumber) {
    ctx.stateWriter.updateSubTask({ ...st, headSha: nextSha, prNumber: nextPr, updatedAt: ctx.nowIso });
  }
}

function isFastLaneMergeEventValid(
  st: NonNullable<ReturnType<HubStoragePort["getSubTask"]>>,
  params: BusinessTriggerParams,
  autoMergeEnabled: boolean | undefined,
): boolean {
  if (params.triggerEvent === "merge_gate_auto_approved") {
    return autoMergeEnabled === true && st.state === "awaiting_merge" && params.payload["commitSha"] === st.headSha;
  }
  if (params.triggerEvent === "merge_gate_passed_awaiting_owner") {
    return st.state === "awaiting_merge" && params.payload["commitSha"] === st.headSha;
  }
  if (params.triggerEvent === "owner_merge_approved" || params.triggerEvent === "owner_merge_rejected") {
    return st.state === "awaiting_owner_merge_approval" && params.payload["expectedCommitSha"] === st.headSha;
  }
  return true;
}

export function isTriggerValidForEntity(
  hubStore: HubStoragePort,
  params: BusinessTriggerParams,
  autoMergeEnabled?: boolean,
): boolean {
  if (params.layer !== "sub_task") return true;
  if (params.workGroupId === null || params.issueNumber === null) {
    return !isCommitScopedFactEvent(params.triggerEvent);
  }
  const st = hubStore.getSubTask(params.workGroupId, params.issueNumber);
  if (st === null) return !isCommitScopedFactEvent(params.triggerEvent);
  if (!isFastLaneMergeEventValid(st, params, autoMergeEnabled)) return false;
  if (!isCommitScopedFactEvent(params.triggerEvent)) return true;
  const eventSha = extractCommitShaForFact(params.triggerEvent, params.subjectKey, params.payload);
  return isCommitFactMatchingHeadSha(params.triggerEvent, eventSha, st.headSha);
}

export function isKnownFactValidForEntity(
  hubStore: HubStoragePort,
  layer: HubRuleLayer,
  fact: StoredKnownFact,
): boolean {
  if (layer !== "sub_task" || !isCommitScopedFactEvent(fact.factEvent)) return true;
  if (fact.workGroupId === null || fact.issueNumber === null) return false;
  const st = hubStore.getSubTask(fact.workGroupId, fact.issueNumber);
  if (st === null) return false;
  return isCommitFactMatchingHeadSha(fact.factEvent, fact.commitSha, st.headSha);
}

export function readCurrentWorkGroupTrack(
  hubStore: HubStoragePort,
  params: Pick<BusinessTriggerParams, "layer" | "workGroupId">,
): WorkGroupTrack | undefined {
  if (params.layer === "liaison" || params.workGroupId === null) return undefined;
  return hubStore.getWorkGroup(params.workGroupId)?.track;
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

export function readCurrentEntityStateEpoch(
  hubStore: HubStoragePort,
  params: BusinessTriggerParams,
): number {
  if (params.layer === "work_group" && params.workGroupId !== null) {
    return hubStore.getWorkGroup(params.workGroupId)?.stateEpoch ?? 1;
  }
  if (params.layer === "sub_task" && params.workGroupId !== null && params.issueNumber !== null) {
    return hubStore.getSubTask(params.workGroupId, params.issueNumber)?.stateEpoch ?? 1;
  }
  if (params.layer === "liaison") {
    return hubStore.getLiaison(params.projectId)?.stateEpoch ?? 1;
  }
  return 1;
}

function writeLiaisonStateInTx(ctx: SyncStepContext, projectId: ProjectId, nextState: HubLiaisonState): void {
  const liaison = ctx.hubStore.getLiaison(projectId);
  const nextEpoch = liaison === null ? 1 : (liaison.state !== nextState ? liaison.stateEpoch + 1 : liaison.stateEpoch);
  ctx.stateWriter.saveLiaison({
    projectId, state: nextState, stateEpoch: nextEpoch, preHaltState: liaison?.preHaltState ?? null,
    queueHalted: liaison?.queueHalted ?? false, haltedReason: liaison?.haltedReason ?? null, updatedAt: ctx.nowIso,
  });
}

export function transitionWorkGroupStateInTx(
  ctx: SyncStepContext,
  params: Pick<BusinessTriggerParams, "workGroupId" | "issueNumber" | "triggerEvent">,
  nextState: string,
): void {
  if (params.workGroupId === null) return;
  const wg = ctx.hubStore.getWorkGroup(params.workGroupId);
  const parsed = WorkGroupStateSchema.safeParse(nextState);
  if (wg === null || !parsed.success || wg.state === parsed.data) return;
  const archivedAt = parsed.data === "disbanded" ? ctx.nowIso : wg.archivedAt;
  ctx.stateWriter.updateWorkGroup({ ...wg, state: parsed.data, stateEpoch: wg.stateEpoch + 1, archivedAt, updatedAt: ctx.nowIso });
  if (isNonBreakerTerminalWorkGroupState(parsed.data)) {
    closeWorkGroupForNonBreakerTerminalInTx(ctx, {
      projectId: wg.projectId, workGroupId: wg.workGroupId, issueNumber: params.issueNumber,
      targetState: parsed.data, triggerEvent: params.triggerEvent,
    });
  } else if (parsed.data === "disbanded" && wg.track === "fast_track") {
    closeWorkGroupForDisbandedInTx(ctx, { projectId: wg.projectId, workGroupId: wg.workGroupId });
  }
}

function resolveNextApprovedCommitSha(
  st: NonNullable<ReturnType<HubStoragePort["getSubTask"]>>,
  params: BusinessTriggerParams,
  nextState: SubTaskState,
): string | null {
  if (nextState === "merging") {
    const raw = params.triggerEvent === "owner_merge_approved"
      ? params.payload["expectedCommitSha"]
      : params.payload["commitSha"];
    return typeof raw === "string" && raw.length > 0 ? raw : st.headSha;
  }
  if (st.state === "merging" && nextState === "rework_required") return null;
  return st.approvedCommitSha;
}

export function writeEntityStateInTx(
  ctx: SyncStepContext,
  params: BusinessTriggerParams,
  nextState: HubEntityState,
): void {
  if (params.layer === "work_group") {
    transitionWorkGroupStateInTx(ctx, params, nextState);
    return;
  }
  if (params.layer === "sub_task" && params.workGroupId !== null && params.issueNumber !== null) {
    const st = ctx.hubStore.getSubTask(params.workGroupId, params.issueNumber);
    const parsed = SubTaskStateSchema.safeParse(nextState);
    if (st !== null && parsed.success && st.state !== parsed.data) {
      const approvedCommitSha = resolveNextApprovedCommitSha(st, params, parsed.data);
      ctx.stateWriter.updateSubTask({
        ...st, state: parsed.data, stateEpoch: st.stateEpoch + 1, approvedCommitSha, updatedAt: ctx.nowIso,
      });
    }
    return;
  }
  if (params.layer === "liaison" && isLiaisonState(nextState)) {
    writeLiaisonStateInTx(ctx, params.projectId, nextState);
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
    if (
      st !== null &&
      st.state !== "halted" &&
      st.state !== "merged" &&
      st.state !== "escalated_to_full_track" &&
      st.state !== "stopped_for_owner"
    ) {
      ctx.stateWriter.updateSubTask({
        ...st, state: "halted", preHaltState: st.preHaltState ?? st.state,
        haltedReason: reason, updatedAt: ctx.nowIso,
      });
    }
  }
  const wg = ctx.hubStore.getWorkGroup(workGroupId);
  if (
    wg !== null &&
    wg.state !== "halted" &&
    wg.state !== "disbanded" &&
    wg.state !== "completed" &&
    wg.state !== "escalated" &&
    wg.state !== "stopped_for_owner"
  ) {
    ctx.stateWriter.updateWorkGroup({
      ...wg, state: "halted", preHaltState: wg.preHaltState ?? wg.state,
      haltedReason: reason, updatedAt: ctx.nowIso,
    });
  }
  for (const r of ctx.hubStore.listRoles()) {
    if (r.workGroupId === workGroupId) ctx.hubStore.parkPendingInboxForSlot(r.roleSlotKey);
  }
  ctx.hubStore.parkPendingInboxForWorkGroup(workGroupId);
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
    ctx.stateWriter.saveLiaison({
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
    ctx.stateWriter.updateWorkGroup({
      ...wg, state: wg.preHaltState, preHaltState: null, haltedReason: null, updatedAt: ctx.nowIso,
    });
  }
  for (const st of ctx.hubStore.listSubTasks(workGroupId)) {
    if (st.state === "halted" && st.preHaltState !== null) {
      ctx.stateWriter.updateSubTask({
        ...st, state: st.preHaltState, preHaltState: null, haltedReason: null, updatedAt: ctx.nowIso,
      });
    }
  }
  for (const r of allRoles) {
    if (r.workGroupId === workGroupId && r.trippedReason === null) {
      ctx.hubStore.unparkInboxForSlot(r.roleSlotKey);
    }
  }
  ctx.hubStore.unparkInboxForWorkGroup(workGroupId);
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
    ctx.stateWriter.saveLiaison({
      ...liaison, state: liaison.preHaltState, preHaltState: null, haltedReason: null, updatedAt: ctx.nowIso,
    });
  }
}
