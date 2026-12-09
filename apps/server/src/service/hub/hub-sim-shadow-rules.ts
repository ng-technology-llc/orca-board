import type { HubTriggerEvent, ProjectId, WorkGroupId, WorkGroupState, WorkGroupTrack } from "@orca-board/contract";
import { SubTaskStateSchema, WorkGroupStateSchema } from "@orca-board/contract";
import {
  extractCommitShaForFact,
  extractShaFromEvent,
  factCategoryForEvent,
  isCommitFactMatchingHeadSha,
  isCommitScopedFactEvent,
  isWorkerCompletableSubTaskState,
  shouldRecordKnownFact,
} from "./facts/hub-known-fact-rules.ts";
import type { HubTestSabotage } from "./hub-service-types.ts";
import {
  buildShadowFactScope,
  isLiaisonState,
  shadowSubTaskKey,
  type ShadowEvent,
  type ShadowLiaison,
  type ShadowRoleState,
  type ShadowSubTask,
  type ShadowWorkGroup,
} from "./hub-sim-shadow-helpers.ts";
import type {
  HubEntityState,
  HubEventInput,
  HubGitHubWorkItemSnapshot,
  HubRuleEffect,
  HubTransitionRule,
} from "./hub-types.ts";
import { buildRoleSlotKey, buildRuleScopeKey, buildWakeLockKey, matchHubRules } from "./hub-wake-rules.ts";

export interface ShadowRuleEvalContext {
  readonly rules: readonly HubTransitionRule[];
  readonly testSabotage: HubTestSabotage | undefined;
  readonly workGroups: ReadonlyMap<WorkGroupId, ShadowWorkGroup>;
  readonly subTasks: ReadonlyMap<string, ShadowSubTask>;
  readonly liaisons: ReadonlyMap<ProjectId, ShadowLiaison>;
  readonly roles: ReadonlyMap<string, ShadowRoleState>;
  readonly ruleCounters: Map<string, number>;
  readonly counterGroups: Map<string, number>;
  readonly wakeLocks: Set<string>;
  readonly knownFacts: Map<string, Map<string, ShadowEvent>>;
  readonly tripRoleInShadow: (role: ShadowRoleState) => boolean;
}

function pickGitHubTrigger(item: HubGitHubWorkItemSnapshot): HubTriggerEvent | null {
  if (item.prMerged) return "pr_merged";
  if (item.ciStatus === "passed") return "ci_passed";
  if (item.ciStatus === "failed") return "ci_failed";
  return null;
}

export function buildGitHubSnapshotEventInputs(
  items: readonly HubGitHubWorkItemSnapshot[],
  subTasks: ReadonlyMap<string, ShadowSubTask>,
  workGroups?: ReadonlyMap<WorkGroupId, ShadowWorkGroup>,
): readonly HubEventInput[] {
  const out: HubEventInput[] = [];
  for (const item of items) {
    const trigger = pickGitHubTrigger(item);
    if (trigger === null) continue;
    const subjectKey = `${item.prNumber !== null ? String(item.prNumber) : "no-pr"}:${item.headSha ?? "no-sha"}`;
    const st = subTasks.get(shadowSubTaskKey(item.workGroupId, item.issueNumber));
    const isFastTrack = workGroups?.get(item.workGroupId)?.track === "fast_track";
    const autoSubTask = item.layer === undefined && st !== undefined && st.state !== "merged" &&
      (trigger === "ci_passed" || trigger === "ci_failed" || (trigger === "pr_merged" && (isFastTrack || st.state === "awaiting_merge")));
    const layer = item.layer === "sub_task" || autoSubTask ? "sub_task" : "work_group";
    const eventId = `gh:${layer}:${trigger}:${item.workGroupId}:${String(item.issueNumber)}:${subjectKey}`;
    out.push({
      eventId, sourceKey: eventId, layer, triggerEvent: trigger,
      projectId: item.projectId, workGroupId: item.workGroupId, issueNumber: item.issueNumber, subjectKey,
    });
  }
  return out;
}

function readShadowState(ctx: ShadowRuleEvalContext, ev: ShadowEvent): HubEntityState | null {
  if (ev.layer === "work_group" && ev.workGroupId !== null) return ctx.workGroups.get(ev.workGroupId)?.state ?? null;
  if (ev.layer === "sub_task" && ev.workGroupId !== null && ev.issueNumber !== null) {
    return ctx.subTasks.get(shadowSubTaskKey(ev.workGroupId, ev.issueNumber))?.state ?? null;
  }
  return ctx.liaisons.get(ev.projectId)?.state ?? null;
}

function writeShadowState(ctx: ShadowRuleEvalContext, ev: ShadowEvent, nextState: HubEntityState): boolean {
  if (ev.layer === "work_group" && ev.workGroupId !== null) {
    const wg = ctx.workGroups.get(ev.workGroupId);
    const parsed = WorkGroupStateSchema.safeParse(nextState);
    if (wg !== undefined && parsed.success && wg.state !== parsed.data) { wg.state = parsed.data; wg.epoch += 1; return true; }
  } else if (ev.layer === "sub_task" && ev.workGroupId !== null && ev.issueNumber !== null) {
    const st = ctx.subTasks.get(shadowSubTaskKey(ev.workGroupId, ev.issueNumber));
    const parsed = SubTaskStateSchema.safeParse(nextState);
    if (st !== undefined && parsed.success && st.state !== parsed.data) { st.state = parsed.data; st.epoch += 1; return true; }
  } else if (ev.layer === "liaison" && isLiaisonState(nextState)) {
    const l = ctx.liaisons.get(ev.projectId);
    if (l !== undefined && l.state !== nextState) { l.state = nextState; l.epoch += 1; return true; }
  }
  return false;
}

function tripCapRoleInShadow(ctx: ShadowRuleEvalContext, rule: HubTransitionRule, ev: ShadowEvent): boolean {
  if (rule.targetRole === null) return false;
  const slotKey = buildRoleSlotKey({
    projectId: ev.projectId, workGroupId: ev.workGroupId, issueNumber: ev.issueNumber, role: rule.targetRole,
  });
  const role = ctx.roles.get(slotKey);
  return role !== undefined ? ctx.tripRoleInShadow(role) : false;
}

function readShadowTrack(ctx: ShadowRuleEvalContext, ev: ShadowEvent): WorkGroupTrack | undefined {
  if (ev.layer === "liaison" || ev.workGroupId === null) return undefined;
  return ctx.workGroups.get(ev.workGroupId)?.track;
}

function applyShadowAlsoWorkGroup(
  ctx: ShadowRuleEvalContext,
  workGroupId: WorkGroupId | null,
  targetState: WorkGroupState | undefined,
): boolean {
  if (workGroupId === null || targetState === undefined) return false;
  const wg = ctx.workGroups.get(workGroupId);
  const parsed = WorkGroupStateSchema.safeParse(targetState);
  if (wg !== undefined && parsed.success && wg.state !== parsed.data) {
    wg.state = parsed.data;
    wg.epoch += 1;
    return true;
  }
  return false;
}

function applyShadowEffects(
  ctx: ShadowRuleEvalContext,
  ev: ShadowEvent,
  effects: readonly HubRuleEffect[] | undefined,
): boolean {
  if (effects === undefined || ev.layer !== "sub_task" || ev.workGroupId === null || ev.issueNumber === null) {
    return false;
  }
  let changed = false;
  const st = ctx.subTasks.get(shadowSubTaskKey(ev.workGroupId, ev.issueNumber));
  if (st === undefined) return false;
  for (const effect of effects) {
    if (effect.kind === "set_desired_action" && st.desiredAction !== effect.action) {
      st.desiredAction = effect.action;
      changed = true;
    }
  }
  return changed;
}

function applyShadowCounterGroupCheck(params: {
  readonly ctx: ShadowRuleEvalContext;
  readonly rule: HubTransitionRule;
  readonly state: HubEntityState;
  readonly ev: ShadowEvent;
  readonly lockKey: string;
  readonly skipBreaker: boolean;
}): { readonly kind: "proceed" } | { readonly kind: "done"; readonly nextState: HubEntityState | null; readonly changed: boolean } {
  const { ctx, rule, state, ev, lockKey, skipBreaker } = params;
  const cg = rule.counterGroup;
  if (cg === undefined) return { kind: "proceed" };
  const groupScopeKey = buildRuleScopeKey({
    scope: cg.scope, projectId: ev.projectId,
    workGroupId: ev.workGroupId, issueNumber: ev.issueNumber, targetRole: rule.targetRole,
  });
  const gk = `${groupScopeKey}|${cg.groupKey}`;
  const gCount = ctx.counterGroups.get(gk) ?? 0;
  if (!skipBreaker && gCount >= cg.maxTriggers) {
    if (cg.onCapReached === "trip_breaker") {
      return { kind: "done", nextState: null, changed: tripCapRoleInShadow(ctx, rule, ev) };
    }
    ctx.wakeLocks.add(lockKey);
    let capChanged = writeShadowState(ctx, ev, cg.onCapReached.toState);
    if (ev.layer === "sub_task") {
      capChanged = applyShadowAlsoWorkGroup(ctx, ev.workGroupId, cg.onCapReached.alsoTransitionWorkGroupTo) || capChanged;
    }
    capChanged = applyShadowEffects(ctx, ev, cg.onCapReached.effects) || capChanged;
    return {
      kind: "done",
      nextState: cg.onCapReached.toState !== state ? cg.onCapReached.toState : null,
      changed: capChanged,
    };
  }
  ctx.counterGroups.set(gk, gCount + 1);
  return { kind: "proceed" };
}

function applyShadowSingleRule(
  ctx: ShadowRuleEvalContext,
  rule: HubTransitionRule,
  state: HubEntityState,
  ev: ShadowEvent,
): { readonly nextState: HubEntityState | null; readonly changed: boolean } {
  const scopeKey = buildRuleScopeKey({
    scope: rule.counterScope, projectId: ev.projectId,
    workGroupId: ev.workGroupId, issueNumber: ev.issueNumber, targetRole: rule.targetRole,
  });
  const lockKey = buildWakeLockKey({ ruleId: rule.ruleId, scopeKey, subjectKey: ev.subjectKey });
  if (ctx.wakeLocks.has(lockKey)) return { nextState: null, changed: false };
  const skipBreaker = ctx.testSabotage?.skipCircuitBreaker === true;
  const cgRes = applyShadowCounterGroupCheck({ ctx, rule, state, ev, lockKey, skipBreaker });
  if (cgRes.kind === "done") return { nextState: cgRes.nextState, changed: cgRes.changed };
  if (rule.maxTriggerCount !== null) {
    const ck = `${scopeKey}|${rule.ruleId}`;
    const count = ctx.ruleCounters.get(ck) ?? 0;
    if (!skipBreaker && count >= rule.maxTriggerCount) {
      return { nextState: null, changed: tripCapRoleInShadow(ctx, rule, ev) };
    }
    ctx.ruleCounters.set(ck, count + 1);
  }
  ctx.wakeLocks.add(lockKey);
  let wrote = writeShadowState(ctx, ev, rule.toState);
  if (ev.layer === "sub_task") {
    wrote = applyShadowAlsoWorkGroup(ctx, ev.workGroupId, rule.alsoTransitionWorkGroupTo) || wrote;
  }
  wrote = applyShadowEffects(ctx, ev, rule.effects) || wrote;
  return { nextState: rule.toState !== state ? rule.toState : null, changed: wrote };
}

function applyShadowMatchedRules(
  ctx: ShadowRuleEvalContext,
  state: HubEntityState,
  ev: ShadowEvent,
  track: WorkGroupTrack | undefined,
): { readonly nextState: HubEntityState; readonly changed: boolean } {
  let nextState = state;
  let changed = false;
  for (const rule of matchHubRules(ctx.rules, ev.layer, state, ev.triggerEvent, track)) {
    const res = applyShadowSingleRule(ctx, rule, state, ev);
    if (res.changed) changed = true;
    if (res.nextState !== null) nextState = res.nextState;
  }
  return { nextState, changed };
}

function syncShadowSubTaskRef(ctx: ShadowRuleEvalContext, ev: ShadowEvent): void {
  if (ev.layer !== "sub_task" || ev.triggerEvent !== "worker_completed") return;
  if (ev.workGroupId === null || ev.issueNumber === null) return;
  const st = ctx.subTasks.get(shadowSubTaskKey(ev.workGroupId, ev.issueNumber));
  if (st === undefined || !isWorkerCompletableSubTaskState(st.state)) return;
  const nextSha = extractShaFromEvent(ev.subjectKey, ev.payload ?? {});
  if (nextSha !== null) st.headSha = nextSha;
}

function isShadowEventValidForEntity(ctx: ShadowRuleEvalContext, ev: ShadowEvent): boolean {
  if (ev.layer !== "sub_task" || !isCommitScopedFactEvent(ev.triggerEvent)) return true;
  if (ev.workGroupId === null || ev.issueNumber === null) return false;
  const st = ctx.subTasks.get(shadowSubTaskKey(ev.workGroupId, ev.issueNumber));
  if (st === undefined) return false;
  const factSha = extractCommitShaForFact(ev.triggerEvent, ev.subjectKey, ev.payload ?? {});
  return isCommitFactMatchingHeadSha(ev.triggerEvent, factSha, st.headSha);
}

function replayShadowKnownFactsOnce(
  ctx: ShadowRuleEvalContext,
  layer: ShadowEvent["layer"],
  state: HubEntityState,
  scope: string,
  track: WorkGroupTrack | undefined,
): { readonly nextState: HubEntityState; readonly changed: boolean } {
  let nextState = state;
  let changed = false;
  for (const fact of ctx.knownFacts.get(scope)?.values() ?? []) {
    if (!shouldRecordKnownFact(ctx.rules, layer, fact.triggerEvent, track)) continue;
    if (!isShadowEventValidForEntity(ctx, fact)) continue;
    const res = applyShadowMatchedRules(ctx, nextState, fact, track);
    if (res.changed) changed = true;
    nextState = res.nextState;
  }
  return { nextState, changed };
}

export function applyShadowBusinessEvent(ctx: ShadowRuleEvalContext, ev: ShadowEvent): boolean {
  syncShadowSubTaskRef(ctx, ev);
  const track = readShadowTrack(ctx, ev);
  const scope = buildShadowFactScope(ev);
  if (shouldRecordKnownFact(ctx.rules, ev.layer, ev.triggerEvent, track)) {
    const byKey = ctx.knownFacts.get(scope) ?? new Map<string, ShadowEvent>();
    const commitSha = extractCommitShaForFact(ev.triggerEvent, ev.subjectKey, ev.payload ?? {});
    byKey.set(`${factCategoryForEvent(ev.triggerEvent)}|${commitSha}`, ev);
    ctx.knownFacts.set(scope, byKey);
  }
  let state = readShadowState(ctx, ev);
  if (state === null) return false;
  const first = isShadowEventValidForEntity(ctx, ev)
    ? applyShadowMatchedRules(ctx, state, ev, track)
    : { nextState: state, changed: false };
  let nextState = first.nextState;
  let changed = first.changed;
  for (let hop = 0; hop < 8 && nextState !== state; hop += 1) {
    state = nextState;
    const replayed = replayShadowKnownFactsOnce(ctx, ev.layer, state, scope, track);
    if (replayed.changed) changed = true;
    nextState = replayed.nextState;
  }
  return changed;
}
