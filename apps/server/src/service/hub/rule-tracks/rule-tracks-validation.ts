import {
  HubTriggerEventSchema,
  WORK_GROUP_TRACKS,
  WorkGroupTrackSchema,
  type WakeRuleViolation,
} from "@orca-board/contract";
import type { HubRuleLayer } from "../../../adapters/sqlite-hub-types.ts";
import type {
  HubRuleCounterGroupCapTransition,
  HubRuleEffect,
  HubRuleValidationOptions,
  HubTransitionRule,
} from "./rule-track-types.ts";

function isCapTransitionObject(
  onCap: NonNullable<HubTransitionRule["counterGroup"]>["onCapReached"],
): onCap is HubRuleCounterGroupCapTransition {
  return typeof onCap === "object";
}

function collectRuleEffects(rule: HubTransitionRule): readonly HubRuleEffect[] {
  const capEffects =
    rule.counterGroup !== undefined && isCapTransitionObject(rule.counterGroup.onCapReached)
      ? (rule.counterGroup.onCapReached.effects ?? [])
      : [];
  return [...(rule.effects ?? []), ...capEffects];
}

function hasAlsoTransitionWorkGroup(rule: HubTransitionRule): boolean {
  if (rule.alsoTransitionWorkGroupTo !== undefined) return true;
  return (
    rule.counterGroup !== undefined &&
    isCapTransitionObject(rule.counterGroup.onCapReached) &&
    rule.counterGroup.onCapReached.alsoTransitionWorkGroupTo !== undefined
  );
}

function validateRuleTracksField(
  rule: HubTransitionRule,
  violations: WakeRuleViolation[],
): readonly string[] {
  if (rule.layer === "liaison") return ["__liaison__"];
  if (!Array.isArray(rule.tracks) || rule.tracks.length === 0) {
    violations.push({
      ruleIds: [rule.ruleId],
      message: `rule "${rule.ruleId}" in layer "${rule.layer}" must declare a non-empty tracks array`,
    });
    return [];
  }
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const rawTrack of rule.tracks) {
    const parsed = WorkGroupTrackSchema.safeParse(rawTrack);
    if (!parsed.success) {
      violations.push({
        ruleIds: [rule.ruleId],
        message: `rule "${rule.ruleId}" has invalid track "${String(rawTrack)}"`,
      });
      continue;
    }
    const track = parsed.data;
    if (seen.has(track)) {
      violations.push({
        ruleIds: [rule.ruleId],
        message: `rule "${rule.ruleId}" declares duplicate track "${track}"`,
      });
      continue;
    }
    seen.add(track);
    valid.push(track);
  }
  return valid;
}

function validateCounterGroup(
  rule: HubTransitionRule,
  groupSpecs: Map<string, { readonly ruleId: string; readonly scope: string; readonly maxTriggers: number }>,
  trackKeys: readonly string[],
  violations: WakeRuleViolation[],
): void {
  const cg = rule.counterGroup;
  if (cg === undefined) return;
  if (cg.groupKey.trim().length === 0) {
    violations.push({ ruleIds: [rule.ruleId], message: `rule "${rule.ruleId}" counterGroup.groupKey must be non-empty` });
  }
  if (!Number.isInteger(cg.maxTriggers) || cg.maxTriggers < 1) {
    violations.push({ ruleIds: [rule.ruleId], message: `rule "${rule.ruleId}" counterGroup.maxTriggers must be a positive integer` });
  }
  for (const trackKey of trackKeys) {
    const key = `${trackKey}|${cg.groupKey}`;
    const prev = groupSpecs.get(key);
    if (prev === undefined) {
      groupSpecs.set(key, { ruleId: rule.ruleId, scope: cg.scope, maxTriggers: cg.maxTriggers });
    } else if (prev.scope !== cg.scope || prev.maxTriggers !== cg.maxTriggers) {
      violations.push({
        ruleIds: [prev.ruleId, rule.ruleId],
        message: `counterGroup "${cg.groupKey}" on track "${trackKey}" has mismatched scope or maxTriggers`,
      });
    }
  }
}

function validateRuleEffects(
  rule: HubTransitionRule,
  options: HubRuleValidationOptions | undefined,
  violations: WakeRuleViolation[],
): void {
  for (const effect of collectRuleEffects(rule)) {
    if (effect.kind === "set_desired_action" && rule.layer !== "sub_task") {
      violations.push({
        ruleIds: [rule.ruleId],
        message: `rule "${rule.ruleId}" set_desired_action effect is only allowed in layer "sub_task"`,
      });
    }
    if (effect.kind === "rotate_role_slot" && options?.effectHandlers?.rotateRoleSlotInTx === undefined) {
      violations.push({
        ruleIds: [rule.ruleId],
        message: `rule "${rule.ruleId}" declares rotate_role_slot effect without registered rotateRoleSlotInTx handler`,
      });
    }
    if (
      effect.kind === "release_scope_lock_and_promote" &&
      options?.effectHandlers?.releaseScopeLockAndPromoteInTx === undefined
    ) {
      violations.push({
        ruleIds: [rule.ruleId],
        message: `rule "${rule.ruleId}" declares release_scope_lock_and_promote effect without registered releaseScopeLockAndPromoteInTx handler`,
      });
    }
  }
}

function validateSingleRuleBasics(
  rule: HubTransitionRule,
  seenIds: Set<string>,
  violations: WakeRuleViolation[],
): void {
  if (seenIds.has(rule.ruleId)) {
    violations.push({ ruleIds: [rule.ruleId], message: `duplicate ruleId "${rule.ruleId}"` });
  }
  seenIds.add(rule.ruleId);
  if (!HubTriggerEventSchema.safeParse(rule.triggerEvent).success) {
    violations.push({ ruleIds: [rule.ruleId], message: `unregistered triggerEvent "${rule.triggerEvent}"` });
  }
  if ((rule.targetRole === null) !== (rule.promptTemplateKey === null)) {
    violations.push({
      ruleIds: [rule.ruleId],
      message: `rule "${rule.ruleId}" must set both targetRole and promptTemplateKey or neither`,
    });
  }
  if (rule.maxTriggerCount !== null && (!Number.isInteger(rule.maxTriggerCount) || rule.maxTriggerCount < 1)) {
    violations.push({
      ruleIds: [rule.ruleId],
      message: `rule "${rule.ruleId}" maxTriggerCount must be a positive integer or null`,
    });
  }
  if (hasAlsoTransitionWorkGroup(rule) && rule.layer !== "sub_task") {
    violations.push({
      ruleIds: [rule.ruleId],
      message: `rule "${rule.ruleId}" alsoTransitionWorkGroupTo is only allowed in layer "sub_task"`,
    });
  }
}

function recordDispatchAndStateWriters(params: {
  readonly rule: HubTransitionRule;
  readonly trackKeys: readonly string[];
  readonly seenDispatch: Map<string, string>;
  readonly seenStateWriters: Map<string, string>;
  readonly violations: WakeRuleViolation[];
}): void {
  const { rule, trackKeys, seenDispatch, seenStateWriters, violations } = params;
  for (const trackKey of trackKeys) {
    const dispatchKey = `${trackKey}|${rule.layer}|${rule.triggerEvent}|${rule.fromState}|${rule.targetRole ?? "__none__"}`;
    const dup = seenDispatch.get(dispatchKey);
    if (dup !== undefined) {
      violations.push({ ruleIds: [dup, rule.ruleId], message: `duplicate dispatch key (${dispatchKey})` });
    } else {
      seenDispatch.set(dispatchKey, rule.ruleId);
    }
    if (rule.toState !== rule.fromState) {
      const stateKey = `${trackKey}|${rule.layer}|${rule.triggerEvent}|${rule.fromState}`;
      const existingWriter = seenStateWriters.get(stateKey);
      if (existingWriter !== undefined) {
        violations.push({
          ruleIds: [existingWriter, rule.ruleId],
          message: `multiple state-changing rules for (${stateKey})`,
        });
      } else {
        seenStateWriters.set(stateKey, rule.ruleId);
      }
    }
  }
}

function indexWorkGroupRulesByTrackEvent(
  rules: readonly HubTransitionRule[],
): Map<string, HubTransitionRule[]> {
  const index = new Map<string, HubTransitionRule[]>();
  for (const rule of rules) {
    if (rule.layer !== "work_group" || rule.tracks === undefined) continue;
    for (const track of rule.tracks) {
      const key = `${track}|${rule.triggerEvent}`;
      const list = index.get(key);
      if (list !== undefined) list.push(rule);
      else index.set(key, [rule]);
    }
  }
  return index;
}

function validateCrossLayerAlsoTransitionConflicts(
  rules: readonly HubTransitionRule[],
  violations: WakeRuleViolation[],
): void {
  const wgByTrackEvent = indexWorkGroupRulesByTrackEvent(rules);
  for (const rule of rules) {
    if (rule.layer !== "sub_task" || !hasAlsoTransitionWorkGroup(rule) || rule.tracks === undefined) continue;
    for (const track of rule.tracks) {
      for (const wgRule of wgByTrackEvent.get(`${track}|${rule.triggerEvent}`) ?? []) {
        violations.push({
          ruleIds: [rule.ruleId, wgRule.ruleId],
          message: `sub_task rule "${rule.ruleId}" with alsoTransitionWorkGroupTo conflicts with work_group rule "${wgRule.ruleId}" on track "${track}" and event "${rule.triggerEvent}"`,
        });
      }
    }
  }
}

export function validateTrackRuleInvariants(
  rules: readonly HubTransitionRule[],
  options?: HubRuleValidationOptions,
): WakeRuleViolation[] {
  const violations: WakeRuleViolation[] = [];
  const seenIds = new Set<string>();
  const seenDispatch = new Map<string, string>();
  const seenStateWriters = new Map<string, string>();
  const groupSpecs = new Map<string, { readonly ruleId: string; readonly scope: string; readonly maxTriggers: number }>();

  for (const rule of rules) {
    validateSingleRuleBasics(rule, seenIds, violations);
    const trackKeys = validateRuleTracksField(rule, violations);
    validateCounterGroup(rule, groupSpecs, trackKeys, violations);
    validateRuleEffects(rule, options, violations);
    recordDispatchAndStateWriters({ rule, trackKeys, seenDispatch, seenStateWriters, violations });
  }
  validateCrossLayerAlsoTransitionConflicts(rules, violations);
  return violations;
}

export function isRuleCapped(rule: HubTransitionRule): boolean {
  if (rule.maxTriggerCount !== null && Number.isInteger(rule.maxTriggerCount) && rule.maxTriggerCount >= 1) {
    return true;
  }
  return (
    rule.counterGroup !== undefined &&
    Number.isInteger(rule.counterGroup.maxTriggers) &&
    rule.counterGroup.maxTriggers >= 1
  );
}

export function partitionLayerRulesByTrack(
  layer: HubRuleLayer,
  layerRules: readonly HubTransitionRule[],
): readonly { readonly label: string; readonly rules: readonly HubTransitionRule[] }[] {
  if (layer === "liaison") {
    return [{ label: layer, rules: layerRules }];
  }
  const partitions: { readonly label: string; readonly rules: readonly HubTransitionRule[] }[] = [];
  for (const track of WORK_GROUP_TRACKS) {
    const subset = layerRules.filter((r) => r.tracks?.includes(track) === true);
    if (subset.length > 0) {
      partitions.push({ label: `${layer}[${track}]`, rules: subset });
    }
  }
  return partitions;
}
