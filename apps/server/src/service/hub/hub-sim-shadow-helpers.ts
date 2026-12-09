import type {
  AgentId,
  HubTriggerEvent,
  ProjectId,
  RoleKind,
  SubTaskState,
  WorkGroupId,
  WorkGroupState,
  WorkGroupTrack,
} from "@orca-board/contract";
import type { ServerLogger } from "../../adapters/logger.ts";
import {
  HUB_LIAISON_STATES,
  type HubLiaisonState,
  type HubRuleLayer,
  type HubSubTaskDesiredAction,
} from "../../adapters/sqlite-hub-types.ts";
import type { HubService } from "./hub-service-types.ts";
import { createSilentSimLogger } from "./hub-sim-env.ts";
import type {
  HubArmAlarmInput,
  HubEventInput,
  HubLimitsConfig,
  HubRoleRegistrationInput,
} from "./hub-types.ts";
import { buildRuleScopeKey } from "./hub-wake-rules.ts";

export interface SimDropAudit {
  readonly atMs: number;
  readonly messageId: string;
  readonly lockKey: string;
  readonly roleSlotKey: string;
  readonly ruleId: string;
  readonly dropReason: string;
  readonly droppedAt: string;
}

export interface SimDropRecord {
  readonly shadowVersion: number;
  readonly commitSeq: number;
  killedAtCommit: boolean;
}

export interface ShadowEntityVersion<S extends string> {
  readonly state: S;
  readonly epoch: number;
}

interface ShadowSubTaskVersion extends ShadowEntityVersion<SubTaskState> {
  readonly desiredAction: HubSubTaskDesiredAction | null;
}

export interface SimShadowSnapshot {
  readonly workGroups: ReadonlyMap<WorkGroupId, ShadowEntityVersion<WorkGroupState>>;
  readonly subTasks: ReadonlyMap<string, ShadowSubTaskVersion>;
  readonly liaisons: ReadonlyMap<ProjectId, ShadowEntityVersion<HubLiaisonState>>;
}

export interface ShadowEvent {
  readonly layer: HubRuleLayer;
  readonly triggerEvent: HubTriggerEvent;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly subjectKey: string;
  readonly payload?: Readonly<Record<string, unknown>>;
}

export interface ShadowRoleState {
  readonly roleSlotKey: string;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly role: RoleKind;
  agentId: AgentId | null;
  lastObservedTurn: number;
  expectedHubTurns: number;
  bypassTurnCount: number;
  maxBypassTurnCount: number;
  wakeCount: number;
  maxWakeCount: number;
  timeoutAtMs: number;
  tripped: boolean;
}

export interface ShadowAlarmMeta {
  readonly alarmKey: string;
  readonly layer: HubRuleLayer;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly roleSlotKey: string;
}

export interface ShadowWorkGroup {
  readonly track: WorkGroupTrack;
  state: WorkGroupState;
  epoch: number;
  preHaltState: WorkGroupState | null;
  queueHalted: boolean;
  readonly trippedSlots: Set<string>;
}

export interface ShadowSubTask {
  state: SubTaskState;
  epoch: number;
  preHaltState: SubTaskState | null;
  headSha: string | null;
  desiredAction: HubSubTaskDesiredAction | null;
}

export interface ShadowLiaison {
  state: HubLiaisonState;
  epoch: number;
  preHaltState: HubLiaisonState | null;
  queueHalted: boolean;
  readonly trippedSlots: Set<string>;
}

export type ShadowPendingControlOp =
  | { readonly kind: "disband"; readonly workGroupId: WorkGroupId }
  | {
      readonly kind: "reset";
      readonly roleSlotKey: string;
      readonly extendTimeoutMs?: number;
      readonly resetRuleScopeKeys?: readonly string[];
    };

export interface SimShadowHooks {
  recordInitWorkGroup(workGroupId: WorkGroupId, state: WorkGroupState, track: WorkGroupTrack): void;
  recordInitSubTask(workGroupId: WorkGroupId, issueNumber: number, state: SubTaskState, headSha?: string | null): void;
  recordInitLiaison(projectId: ProjectId): void;
  recordRegisterRole(input: HubRoleRegistrationInput, limits: HubLimitsConfig, nowMs: number): void;
  recordArmAlarm(input: HubArmAlarmInput): void;
  registerInputEvent(input: HubEventInput): void;
  setPendingControlOp(op: ShadowPendingControlOp | null): void;
  recordDropAudit(entry: SimDropAudit): void;
}

export function shadowSubTaskKey(workGroupId: WorkGroupId, issueNumber: number): string {
  return `${workGroupId}:${String(issueNumber)}`;
}

export function isLiaisonState(value: string): value is HubLiaisonState {
  return HUB_LIAISON_STATES.some((s) => s === value);
}

export function buildShadowFactScope(ev: ShadowEvent): string {
  if (ev.layer === "sub_task" && ev.workGroupId !== null && ev.issueNumber !== null) {
    return `st:${ev.workGroupId}:${String(ev.issueNumber)}`;
  }
  if (ev.layer === "work_group" && ev.workGroupId !== null) return `wg:${ev.workGroupId}`;
  return `proj:${ev.projectId}`;
}

export function toShadowEvent(input: HubEventInput): ShadowEvent {
  return {
    layer: input.layer ?? (input.workGroupId === null ? "liaison" : "work_group"),
    triggerEvent: input.triggerEvent,
    projectId: input.projectId,
    workGroupId: input.workGroupId,
    issueNumber: input.issueNumber,
    subjectKey: input.subjectKey ?? input.eventId,
    ...(input.payload !== undefined ? { payload: input.payload } : {}),
  };
}

export function resetShadowRoleCounters(
  counters: Map<string, number>,
  role: ShadowRoleState,
  explicitScopes?: readonly string[],
): void {
  const scopeKinds: readonly ("role_slot" | "work_group" | "sub_task" | "project")[] =
    role.workGroupId === null
      ? ["role_slot", "project"]
      : role.issueNumber === null
        ? ["role_slot", "work_group"]
        : ["role_slot", "work_group", "sub_task"];
  const scopes = explicitScopes ?? scopeKinds.map((scope) => buildRuleScopeKey({
    scope, projectId: role.projectId, workGroupId: role.workGroupId, issueNumber: role.issueNumber, targetRole: role.role,
  }));
  for (const key of [...counters.keys()]) {
    if (scopes.some((s) => key.startsWith(`${s}|`))) counters.delete(key);
  }
}

export function haltWorkGroupInShadow(params: {
  readonly workGroups: ReadonlyMap<WorkGroupId, ShadowWorkGroup>;
  readonly subTasks: ReadonlyMap<string, ShadowSubTask>;
  readonly role: ShadowRoleState | undefined;
  readonly roleSlotKey: string;
  readonly workGroupId: WorkGroupId;
}): boolean {
  const wg = params.workGroups.get(params.workGroupId);
  if (wg === undefined || wg.state === "disbanded" || wg.state === "completed") return false;
  let changed = false;
  const issueNumber = params.role?.issueNumber ?? null;
  if (issueNumber !== null) {
    const st = params.subTasks.get(shadowSubTaskKey(params.workGroupId, issueNumber));
    if (st !== undefined && st.state !== "halted" && st.state !== "merged") {
      st.preHaltState = st.state;
      st.state = "halted";
      changed = true;
    }
  }
  wg.trippedSlots.add(params.roleSlotKey);
  if (wg.state !== "halted") {
    wg.preHaltState = wg.state;
    wg.state = "halted";
    changed = true;
  }
  return changed;
}

export function restoreHaltedSubTasksInShadow(
  subTasks: ReadonlyMap<string, ShadowSubTask>,
  workGroupId: WorkGroupId,
): boolean {
  const prefix = `${workGroupId}:`;
  let changed = false;
  for (const [key, st] of subTasks) {
    if (key.startsWith(prefix) && st.state === "halted" && st.preHaltState !== null) {
      st.state = st.preHaltState;
      st.preHaltState = null;
      changed = true;
    }
  }
  return changed;
}

export function buildShadowSnapshot(
  workGroups: ReadonlyMap<WorkGroupId, ShadowWorkGroup>,
  subTasks: ReadonlyMap<string, ShadowSubTask>,
  liaisons: ReadonlyMap<ProjectId, ShadowLiaison>,
): SimShadowSnapshot {
  const wgs = new Map<WorkGroupId, ShadowEntityVersion<WorkGroupState>>();
  for (const [id, wg] of workGroups) wgs.set(id, { state: wg.state, epoch: wg.epoch });
  const sts = new Map<string, ShadowSubTaskVersion>();
  for (const [key, st] of subTasks) sts.set(key, { state: st.state, epoch: st.epoch, desiredAction: st.desiredAction });
  const ls = new Map<ProjectId, ShadowEntityVersion<HubLiaisonState>>();
  for (const [id, l] of liaisons) ls.set(id, { state: l.state, epoch: l.epoch });
  return { workGroups: wgs, subTasks: sts, liaisons: ls };
}

export function applyShadowRoleTurnAdvance(role: ShadowRoleState, observedTurn: number): boolean {
  if (observedTurn <= role.lastObservedTurn) return false;
  const turnDelta = observedTurn - role.lastObservedTurn;
  const authorizedUsed = Math.min(turnDelta, role.expectedHubTurns);
  const bypassAdded = turnDelta - authorizedUsed;
  role.lastObservedTurn = observedTurn;
  role.expectedHubTurns -= authorizedUsed;
  role.bypassTurnCount += bypassAdded;
  return bypassAdded > 0 && !role.tripped && role.bypassTurnCount >= role.maxBypassTurnCount;
}

export function createShadowAuditingLogger(shadow: SimShadowHooks, nowMs: () => number): ServerLogger {
  const base = createSilentSimLogger();
  return {
    ...base,
    operation: (action: string, fields?: Readonly<Record<string, unknown>>): void => {
      if (action !== "hub_inbox_message_dropped" || fields === undefined) return;
      const { messageId, lockKey, roleSlotKey, ruleId, dropReason, droppedAt } = fields;
      if (
        typeof messageId === "string" && typeof lockKey === "string" &&
        typeof roleSlotKey === "string" && typeof ruleId === "string" &&
        typeof dropReason === "string" && typeof droppedAt === "string"
      ) {
        shadow.recordDropAudit({ atMs: nowMs(), messageId, lockKey, roleSlotKey, ruleId, dropReason, droppedAt });
      }
    },
  };
}

export function wrapHubWithShadow(params: {
  readonly inner: HubService;
  readonly shadow: SimShadowHooks;
  readonly limits: HubLimitsConfig;
  readonly nowMs: () => number;
}): HubService {
  const { inner, shadow, limits, nowMs } = params;
  return {
    ruleGraph: inner.ruleGraph,
    start: () => inner.start(),
    reconcileAfterReconnect: () => inner.reconcileAfterReconnect(),
    stop: () => inner.stop(),
    isReconciling: () => inner.isReconciling(),
    initWorkGroup: (i) => { shadow.recordInitWorkGroup(i.workGroupId, i.initialState ?? "awaiting_plan", i.track); return inner.initWorkGroup(i); },
    getWorkGroup: (id) => inner.getWorkGroup(id),
    initSubTask: (i) => { shadow.recordInitSubTask(i.workGroupId, i.issueNumber, i.initialState ?? "queued", i.initialHeadSha ?? null); return inner.initSubTask(i); },
    getSubTask: (wg, issue) => inner.getSubTask(wg, issue),
    initLiaison: (p) => { shadow.recordInitLiaison(p); return inner.initLiaison(p); },
    getLiaison: (p) => inner.getLiaison(p),
    disbandWorkGroup: async (wg) => {
      shadow.setPendingControlOp({ kind: "disband", workGroupId: wg });
      try { await inner.disbandWorkGroup(wg); } finally { shadow.setPendingControlOp(null); }
    },
    registerRole: (i) => { shadow.recordRegisterRole(i, limits, nowMs()); return inner.registerRole(i); },
    getRole: (k) => inner.getRole(k),
    getRoleByAgentId: (a) => inner.getRoleByAgentId(a),
    resetRoleBreaker: async (p) => {
      shadow.setPendingControlOp({ kind: "reset", ...p });
      try { await inner.resetRoleBreaker(p); } finally { shadow.setPendingControlOp(null); }
    },
    resetRuleCounters: (s) => { inner.resetRuleCounters(s); },
    handleEvent: (ev) => { shadow.registerInputEvent(ev); return inner.handleEvent(ev); },
    handleHerdrSignal: (sig) => inner.handleHerdrSignal(sig),
    drain: () => inner.drain(),
    listPendingInboxForSlot: (k) => inner.listPendingInboxForSlot(k),
    discardInboxForSlot: (p) => inner.discardInboxForSlot(p),
    armTaskAlarm: (i) => { shadow.recordArmAlarm(i); return inner.armTaskAlarm(i); },
    cancelTaskAlarm: (k) => inner.cancelTaskAlarm(k),
    listArmedAlarms: () => inner.listArmedAlarms(),
    listAlerts: (f) => inner.listAlerts(f),
    resolveAlert: (id) => inner.resolveAlert(id),
    requestScopeLock: (i) => inner.requestScopeLock(i),
  };
}
