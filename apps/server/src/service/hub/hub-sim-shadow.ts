import type { AgentId, ProjectId, SubTaskState, WorkGroupId, WorkGroupState, WorkGroupTrack } from "@orca-board/contract";
import { WorkGroupStateSchema } from "@orca-board/contract";
import type { HubTestSabotage } from "./hub-service-types.ts";
import type { CommittedAppendedEvent, CommittedBreakerAlert, TxCommitRecord } from "./hub-sim-crash-store.ts";
import type { ShadowVerificationView } from "./hub-sim-drop-check.ts";
import {
  applyShadowRoleTurnAdvance,
  buildShadowSnapshot,
  haltWorkGroupInShadow,
  resetShadowRoleCounters,
  restoreHaltedSubTasksInShadow,
  shadowSubTaskKey,
  toShadowEvent,
  type ShadowAlarmMeta,
  type ShadowEvent,
  type ShadowLiaison,
  type ShadowPendingControlOp,
  type ShadowRoleState,
  type ShadowSubTask,
  type ShadowWorkGroup,
  type SimDropAudit,
  type SimDropRecord,
  type SimShadowHooks,
  type SimShadowSnapshot,
} from "./hub-sim-shadow-helpers.ts";
import { applyShadowBusinessEvent, buildGitHubSnapshotEventInputs } from "./hub-sim-shadow-rules.ts";
import type {
  HubArmAlarmInput,
  HubEventInput,
  HubGitHubWorkItemSnapshot,
  HubHerdrTerminalSnapshot,
  HubLimitsConfig,
  HubRoleRegistrationInput,
  HubTransitionRule,
} from "./hub-types.ts";
import { buildRoleSlotKey, matchHubRules } from "./hub-wake-rules.ts";

export type { SimDropAudit, SimShadowSnapshot };

type RegisteredSeqOp =
  | { readonly kind: "event"; readonly input: HubEventInput }
  | ShadowPendingControlOp;

function deleteScopePrefixKeys(counters: Map<string, number>, scope: string): void {
  const prefix = `${scope}|`;
  for (const key of [...counters.keys()]) {
    if (key.startsWith(prefix)) counters.delete(key);
  }
}

/**
 * Append-only versioned test-side shadow model.
 * Every state mutation appends a new immutable version (v0, v1, v2, ...);
 * existing versions are NEVER overwritten. Drops bind to the immutable version
 * at the exact SQLite commit where the drop persisted.
 */
export class SimShadowModel implements ShadowVerificationView, SimShadowHooks {
  readonly dropAudit: SimDropAudit[] = [];
  readonly dropAuditByLockKey = new Map<string, SimDropAudit>();
  readonly dbDropByLockKey = new Map<string, SimDropRecord>();

  private readonly versions: SimShadowSnapshot[] = [];
  private readonly rules: readonly HubTransitionRule[];
  private readonly limits: HubLimitsConfig;
  private readonly testSabotage: HubTestSabotage | undefined;
  private readonly workGroups = new Map<WorkGroupId, ShadowWorkGroup>();
  private readonly subTasks = new Map<string, ShadowSubTask>();
  private readonly liaisons = new Map<ProjectId, ShadowLiaison>();
  private readonly roles = new Map<string, ShadowRoleState>();
  private readonly alarms = new Map<string, ShadowAlarmMeta>();
  private readonly ruleCounters = new Map<string, number>();
  private readonly counterGroups = new Map<string, number>();
  private readonly wakeLocks = new Set<string>();
  private readonly knownFacts = new Map<string, Map<string, ShadowEvent>>();
  private readonly inputByEventId = new Map<string, HubEventInput>();
  private readonly githubByEventId = new Map<string, HubEventInput>();
  private readonly registeredBySeq = new Map<number, RegisteredSeqOp>();
  private pendingControlOp: ShadowPendingControlOp | null = null;
  private lastHerdrTerminals: readonly HubHerdrTerminalSnapshot[] = [];
  private nextCommitSeq = 1;

  constructor(rules: readonly HubTransitionRule[], limits: HubLimitsConfig, testSabotage?: HubTestSabotage) {
    this.rules = rules;
    this.limits = limits;
    this.testSabotage = testSabotage;
    this.appendVersion();
  }

  allocateCommitSeq(): number { const seq = this.nextCommitSeq; this.nextCommitSeq += 1; return seq; }
  getLatestVersion(): number { return this.versions.length - 1; }
  getVersion(version: number): SimShadowSnapshot | undefined { return this.versions[version]; }
  getLatestSnapshot(): SimShadowSnapshot { return this.versions[this.versions.length - 1] ?? buildShadowSnapshot(this.workGroups, this.subTasks, this.liaisons); }

  private appendVersion(): number {
    this.versions.push(buildShadowSnapshot(this.workGroups, this.subTasks, this.liaisons));
    return this.versions.length - 1;
  }

  isWorkGroupBlockedInShadow(workGroupId: WorkGroupId): boolean {
    const wg = this.workGroups.get(workGroupId);
    return wg !== undefined && (wg.queueHalted || wg.state === "halted" || wg.state === "disbanded");
  }

  isWorkGroupQueueHaltedOrDisbanded(workGroupId: WorkGroupId): boolean {
    const wg = this.workGroups.get(workGroupId);
    return wg === undefined || wg.queueHalted || wg.state === "disbanded";
  }

  isRoleTrippedInShadow(roleSlotKey: string, workGroupId: WorkGroupId | null, projectId: ProjectId): boolean {
    if (workGroupId !== null) return this.workGroups.get(workGroupId)?.trippedSlots.has(roleSlotKey) === true;
    return this.liaisons.get(projectId)?.trippedSlots.has(roleSlotKey) === true;
  }

  getProjectedWorkGroupState(workGroupId: WorkGroupId): WorkGroupState | null {
    const wg = this.workGroups.get(workGroupId);
    if (wg === undefined) return null;
    let projected: WorkGroupState = wg.state === "halted" ? (wg.preHaltState ?? wg.state) : wg.state;
    for (const op of this.registeredBySeq.values()) {
      if (op.kind !== "event" || op.input.workGroupId !== workGroupId || (op.input.layer ?? "work_group") !== "work_group") continue;
      for (const rule of matchHubRules(this.rules, "work_group", projected, op.input.triggerEvent, wg.track)) {
        const parsed = WorkGroupStateSchema.safeParse(rule.toState);
        if (parsed.success && parsed.data !== projected) projected = parsed.data;
      }
    }
    return projected;
  }

  recordInitWorkGroup(workGroupId: WorkGroupId, state: WorkGroupState, track: WorkGroupTrack): void {
    this.workGroups.set(workGroupId, { track, state, epoch: 1, preHaltState: null, queueHalted: false, trippedSlots: new Set<string>() });
    this.appendVersion();
  }

  recordInitSubTask(workGroupId: WorkGroupId, issueNumber: number, state: SubTaskState, headSha: string | null = null): void {
    this.subTasks.set(shadowSubTaskKey(workGroupId, issueNumber), { state, epoch: 1, preHaltState: null, headSha, desiredAction: null });
    this.appendVersion();
  }

  recordInitLiaison(projectId: ProjectId): void {
    this.liaisons.set(projectId, { state: "active", epoch: 1, preHaltState: null, queueHalted: false, trippedSlots: new Set<string>() });
    this.appendVersion();
  }

  recordRegisterRole(input: HubRoleRegistrationInput, limits: HubLimitsConfig, nowMs: number): void {
    const roleSlotKey = input.roleSlotKey ?? buildRoleSlotKey({ projectId: input.projectId, workGroupId: input.workGroupId, issueNumber: input.issueNumber, role: input.role });
    const prev = this.roles.get(roleSlotKey);
    this.roles.set(roleSlotKey, {
      roleSlotKey, projectId: input.projectId, workGroupId: input.workGroupId,
      issueNumber: input.issueNumber, role: input.role, agentId: input.agentId,
      lastObservedTurn: input.initialTurn ?? 0, expectedHubTurns: 0,
      bypassTurnCount: prev?.bypassTurnCount ?? 0, maxBypassTurnCount: input.maxBypassTurnCount ?? limits.maxBypassTurnsPerRole,
      wakeCount: prev?.wakeCount ?? 0, maxWakeCount: input.maxWakeCount ?? limits.maxWakesPerRole,
      timeoutAtMs: nowMs + (input.roleTimeoutMs ?? limits.roleTimeoutMs), tripped: prev?.tripped ?? false,
    });
  }

  recordRoleRespawned(roleSlotKey: string, agentId: AgentId, initialTurn: number, nowMs: number): void {
    const role = this.roles.get(roleSlotKey);
    if (role === undefined) return;
    role.agentId = agentId; role.lastObservedTurn = initialTurn; role.expectedHubTurns = 0;
    role.bypassTurnCount = 0; role.wakeCount = 0; role.timeoutAtMs = nowMs + this.limits.roleTimeoutMs; role.tripped = false;
  }

  recordArmAlarm(input: HubArmAlarmInput): void {
    this.alarms.set(input.alarmKey, {
      alarmKey: input.alarmKey, layer: input.layer ?? "work_group", projectId: input.projectId,
      workGroupId: input.workGroupId, issueNumber: input.issueNumber, roleSlotKey: input.roleSlotKey,
    });
  }

  recordFetchedHerdrSnapshot(terminals: readonly HubHerdrTerminalSnapshot[]): void { this.lastHerdrTerminals = terminals; }

  recordFetchedGitHubSnapshot(items: readonly HubGitHubWorkItemSnapshot[]): void {
    for (const ev of buildGitHubSnapshotEventInputs(items, this.subTasks, this.workGroups)) this.githubByEventId.set(ev.eventId, ev);
  }

  registerInputEvent(input: HubEventInput): void { this.inputByEventId.set(input.eventId, input); }
  setPendingControlOp(op: ShadowPendingControlOp | null): void { this.pendingControlOp = op; }

  recordDropAudit(entry: SimDropAudit): void {
    this.dropAudit.push(entry);
    if (!this.dropAuditByLockKey.has(entry.lockKey)) this.dropAuditByLockKey.set(entry.lockKey, entry);
  }

  markCommitKilled(commitSeq: number): void {
    for (const rec of this.dbDropByLockKey.values()) { if (rec.commitSeq === commitSeq) rec.killedAtCommit = true; }
  }

  applyCommittedBatch(batch: TxCommitRecord, commitSeq: number, nowMs: number): void {
    for (const ae of batch.appendedEvents) this.bindAppendedEvent(ae);
    for (const alarm of batch.armedAlarms) this.alarms.set(alarm.alarmKey, alarm);
    this.applyWakeAndCounterUpdates(batch);
    let stateChanged = false;
    if (batch.completedReconcile) stateChanged = this.applyReconcileTurnAdvances() || stateChanged;
    for (const wm of batch.processedWatermarks) stateChanged = this.applyWatermarkTurn(wm.agentId, wm.turn) || stateChanged;
    for (const fired of batch.firedAlarms) stateChanged = this.applyFiredAlarm(fired.alarmKey, fired.dueAt) || stateChanged;
    for (const seq of batch.processedEventSeqs) stateChanged = this.applyProcessedEventSeq(seq, nowMs) || stateChanged;
    for (const seq of batch.haltedEventSeqs) stateChanged = this.applyHaltedEventSeq(seq) || stateChanged;
    if (stateChanged) this.appendVersion();

    const dropVersion = this.getLatestVersion();
    for (const key of batch.droppedLockKeys) {
      if (!this.dbDropByLockKey.has(key)) this.dbDropByLockKey.set(key, { shadowVersion: dropVersion, commitSeq, killedAtCommit: false });
    }
    if (batch.processedEventSeqs.length === 0 && this.applyValidatedWakeLimitTrips(batch.trippedAlerts, nowMs)) this.appendVersion();
  }

  private bindAppendedEvent(ae: CommittedAppendedEvent): void {
    if (this.pendingControlOp !== null) {
      if ((ae.triggerEvent === "work_group_disbanded" && this.pendingControlOp.kind === "disband") || (ae.triggerEvent === "owner_breaker_reset" && this.pendingControlOp.kind === "reset")) {
        this.registeredBySeq.set(ae.eventSeq, this.pendingControlOp);
        this.pendingControlOp = null;
        return;
      }
    }
    const input = this.inputByEventId.get(ae.eventId) ?? this.githubByEventId.get(ae.eventId);
    if (input !== undefined) { this.registeredBySeq.set(ae.eventSeq, { kind: "event", input }); return; }
    if (ae.triggerEvent === "scope_lock_acquired") {
      this.registeredBySeq.set(ae.eventSeq, {
        kind: "event",
        input: { eventId: ae.eventId, layer: ae.layer, triggerEvent: ae.triggerEvent, projectId: ae.projectId, workGroupId: ae.workGroupId, issueNumber: ae.issueNumber, ...(ae.subjectKey !== null ? { subjectKey: ae.subjectKey } : {}), payload: ae.payload },
      });
    }
  }

  private applyWakeAndCounterUpdates(batch: TxCommitRecord): void {
    for (const w of batch.claimedWakes) { const r = this.roles.get(w.roleSlotKey); if (r !== undefined) { r.wakeCount += 1; r.expectedHubTurns += 1; } }
    for (const w of batch.rolledBackWakes) { const r = this.roles.get(w.roleSlotKey); if (r !== undefined) { r.wakeCount = Math.max(0, r.wakeCount - 1); r.expectedHubTurns = Math.max(0, r.expectedHubTurns - 1); } }
    for (const scope of batch.resetRuleScopes) {
      deleteScopePrefixKeys(this.ruleCounters, scope);
      deleteScopePrefixKeys(this.counterGroups, scope);
    }
  }

  private applyReconcileTurnAdvances(): boolean {
    let changed = false;
    const byAgent = new Map(this.lastHerdrTerminals.map((t) => [t.agentId, t]));
    for (const role of this.roles.values()) {
      const snap = role.agentId !== null ? byAgent.get(role.agentId) : undefined;
      if (snap !== undefined && snap.alive && snap.status !== "error" && applyShadowRoleTurnAdvance(role, snap.turn) && this.testSabotage?.skipCircuitBreaker !== true) {
        changed = this.tripRoleInShadow(role) || changed;
      }
    }
    return changed;
  }

  private applyWatermarkTurn(agentId: AgentId, turn: number): boolean {
    let changed = false;
    for (const role of this.roles.values()) {
      if (role.agentId === agentId && applyShadowRoleTurnAdvance(role, turn) && this.testSabotage?.skipCircuitBreaker !== true) {
        changed = this.tripRoleInShadow(role) || changed;
      }
    }
    return changed;
  }

  private applyValidatedWakeLimitTrips(alerts: readonly CommittedBreakerAlert[], nowMs: number): boolean {
    if (this.testSabotage?.skipCircuitBreaker === true) return false;
    let changed = false;
    for (const alert of alerts) {
      const role = alert.agentId !== null ? [...this.roles.values()].find((r) => r.agentId === alert.agentId && !r.tripped) : undefined;
      if (role === undefined) continue;
      if ((alert.reason === "wake_limit" && role.wakeCount >= role.maxWakeCount) || (alert.reason === "stuck_after_restart" && nowMs >= role.timeoutAtMs)) {
        changed = this.tripRoleInShadow(role) || changed;
      }
    }
    return changed;
  }

  private applyFiredAlarm(alarmKey: string, dueAt: string): boolean {
    const meta = this.alarms.get(alarmKey);
    return meta === undefined ? false : this.evalBusinessEvent({
      layer: meta.layer, triggerEvent: "alarm_fact_check_stuck", projectId: meta.projectId,
      workGroupId: meta.workGroupId, issueNumber: meta.issueNumber, subjectKey: `${alarmKey}:${dueAt}`,
    });
  }

  private applyProcessedEventSeq(seq: number, nowMs: number): boolean {
    const op = this.registeredBySeq.get(seq);
    this.registeredBySeq.delete(seq);
    if (op === undefined) return false;
    if (op.kind === "disband") return this.applyWorkGroupDisbanded(op.workGroupId);
    if (op.kind === "reset") return this.applyBreakerReset(op, nowMs);
    return this.evalBusinessEvent(toShadowEvent(op.input));
  }

  private evalBusinessEvent(ev: ShadowEvent): boolean {
    return applyShadowBusinessEvent({
      rules: this.rules, testSabotage: this.testSabotage, workGroups: this.workGroups, subTasks: this.subTasks,
      liaisons: this.liaisons, roles: this.roles, ruleCounters: this.ruleCounters, counterGroups: this.counterGroups,
      wakeLocks: this.wakeLocks, knownFacts: this.knownFacts, tripRoleInShadow: (role) => this.tripRoleInShadow(role),
    }, ev);
  }

  private applyHaltedEventSeq(seq: number): boolean {
    const op = this.registeredBySeq.get(seq);
    this.registeredBySeq.delete(seq);
    if (op?.kind !== "event") return false;
    if (op.input.workGroupId !== null) { const wg = this.workGroups.get(op.input.workGroupId); if (wg !== undefined) wg.queueHalted = true; }
    else { const l = this.liaisons.get(op.input.projectId); if (l !== undefined) l.queueHalted = true; }
    return false;
  }

  private tripRoleInShadow(role: ShadowRoleState): boolean {
    role.tripped = true;
    if (role.workGroupId !== null) return haltWorkGroupInShadow({ workGroups: this.workGroups, subTasks: this.subTasks, role, roleSlotKey: role.roleSlotKey, workGroupId: role.workGroupId });
    const l = this.liaisons.get(role.projectId);
    if (l === undefined) return false;
    l.trippedSlots.add(role.roleSlotKey);
    if (l.state !== "halted") { l.preHaltState = l.state; l.state = "halted"; return true; }
    return false;
  }

  private applyWorkGroupDisbanded(workGroupId: WorkGroupId): boolean {
    const wg = this.workGroups.get(workGroupId);
    if (wg === undefined || wg.state === "disbanded") return false;
    wg.epoch += 1; wg.state = "disbanded"; wg.preHaltState = null;
    return true;
  }

  private applyBreakerReset(op: Extract<ShadowPendingControlOp, { kind: "reset" }>, nowMs: number): boolean {
    const role = this.roles.get(op.roleSlotKey);
    if (role === undefined) return false;
    role.wakeCount = 0; role.bypassTurnCount = 0; role.expectedHubTurns = 0; role.tripped = false;
    role.timeoutAtMs = nowMs + (op.extendTimeoutMs ?? this.limits.roleTimeoutMs);
    resetShadowRoleCounters(this.ruleCounters, role, op.resetRuleScopeKeys);
    resetShadowRoleCounters(this.counterGroups, role, op.resetRuleScopeKeys);
    if (role.workGroupId === null) {
      const l = this.liaisons.get(role.projectId);
      if (l === undefined) return false;
      l.trippedSlots.delete(op.roleSlotKey);
      if (l.trippedSlots.size === 0 && l.state === "halted" && l.preHaltState !== null) { l.state = l.preHaltState; l.preHaltState = null; return true; }
      return false;
    }
    const wg = this.workGroups.get(role.workGroupId);
    if (wg === undefined) return false;
    wg.trippedSlots.delete(op.roleSlotKey);
    if (wg.trippedSlots.size > 0) return false;
    let changed = false;
    if (wg.state === "halted" && wg.preHaltState !== null) { wg.state = wg.preHaltState; wg.preHaltState = null; changed = true; }
    return restoreHaltedSubTasksInShadow(this.subTasks, role.workGroupId) || changed;
  }
}
