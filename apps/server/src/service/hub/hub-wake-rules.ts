import {
  HubTriggerEventSchema,
  type HubTriggerEvent,
  type ProjectId,
  type RoleKind,
  type WakeRuleViolation,
  type WorkGroupId,
} from "@orca-board/contract";
import { HUB_RULE_LAYERS, type HubRuleLayer } from "../../adapters/sqlite-hub-types.ts";
import type { HubCounterScope, HubEntityState, HubTransitionRule } from "./hub-types.ts";

export { DEFAULT_HUB_RULES } from "./hub-default-rules.ts";

export interface HubRuleSccGraph {
  readonly rules: readonly HubTransitionRule[];
  readonly sccsByLayer: Readonly<Record<HubRuleLayer, readonly (readonly string[])[]>>;
}

export interface HubRuleTableValidationResult {
  readonly ok: boolean;
  readonly graph: HubRuleSccGraph;
  readonly violations: readonly WakeRuleViolation[];
}

export class InvalidWakeRuleTableError extends Error {
  readonly violations: readonly WakeRuleViolation[];

  constructor(violations: readonly WakeRuleViolation[]) {
    super(
      `Invalid hub rule table (${String(violations.length)} violation(s)): ${violations.map((v) => v.message).join("; ")}`,
    );
    this.name = "InvalidWakeRuleTableError";
    this.violations = violations;
  }
}

/**
 * Computes strongly connected components (Tarjan's algorithm) in O(V + E).
 */
export function findStronglyConnectedComponents(
  adjacency: ReadonlyMap<string, readonly string[]>,
): readonly (readonly string[])[] {
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  function strongConnect(v: string): void {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of adjacency.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        const lw = lowlink.get(w) ?? 0;
        lowlink.set(v, Math.min(lowlink.get(v) ?? lw, lw));
      } else if (onStack.has(w)) {
        const iw = indices.get(w) ?? 0;
        lowlink.set(v, Math.min(lowlink.get(v) ?? iw, iw));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const component: string[] = [];
      for (;;) {
        const w = stack.pop();
        if (w === undefined) break;
        onStack.delete(w);
        component.push(w);
        if (w === v) break;
      }
      sccs.push(component);
    }
  }

  for (const node of adjacency.keys()) {
    if (!indices.has(node)) strongConnect(node);
  }
  return sccs;
}

function buildStateAdjacency(rules: readonly HubTransitionRule[]): ReadonlyMap<string, readonly string[]> {
  const adj = new Map<string, string[]>();
  for (const r of rules) {
    if (!adj.has(r.fromState)) adj.set(r.fromState, []);
    if (!adj.has(r.toState)) adj.set(r.toState, []);
    const out = adj.get(r.fromState);
    if (out !== undefined && !out.includes(r.toState)) out.push(r.toState);
  }
  return adj;
}

function validateBasicRuleInvariants(rules: readonly HubTransitionRule[]): WakeRuleViolation[] {
  const violations: WakeRuleViolation[] = [];
  const seenIds = new Set<string>();
  const seenDispatch = new Map<string, string>();
  for (const r of rules) {
    if (seenIds.has(r.ruleId)) {
      violations.push({ ruleIds: [r.ruleId], message: `duplicate ruleId "${r.ruleId}"` });
    }
    seenIds.add(r.ruleId);
    if (!HubTriggerEventSchema.safeParse(r.triggerEvent).success) {
      violations.push({ ruleIds: [r.ruleId], message: `unregistered triggerEvent "${r.triggerEvent}"` });
    }
    if ((r.targetRole === null) !== (r.promptTemplateKey === null)) {
      violations.push({ ruleIds: [r.ruleId], message: `rule "${r.ruleId}" must set both targetRole and promptTemplateKey or neither` });
    }
    if (r.maxTriggerCount !== null && (!Number.isInteger(r.maxTriggerCount) || r.maxTriggerCount < 1)) {
      violations.push({ ruleIds: [r.ruleId], message: `rule "${r.ruleId}" maxTriggerCount must be a positive integer or null` });
    }
    const dispatchKey = `${r.layer}|${r.triggerEvent}|${r.fromState}|${r.targetRole ?? "__none__"}`;
    const dup = seenDispatch.get(dispatchKey);
    if (dup !== undefined) {
      violations.push({ ruleIds: [dup, r.ruleId], message: `duplicate dispatch key (${dispatchKey})` });
    } else {
      seenDispatch.set(dispatchKey, r.ruleId);
    }
  }
  return violations;
}

function checkCycleCounterClears(
  layer: HubRuleLayer,
  layerRules: readonly HubTransitionRule[],
  fullSccs: readonly (readonly string[])[],
  violations: WakeRuleViolation[],
): void {
  for (const scc of fullSccs) {
    const members = new Set(scc);
    for (const r of layerRules) {
      const inCycle = members.has(r.fromState) && members.has(r.toState) && (scc.length >= 2 || r.fromState === r.toState);
      if (inCycle && r.clearsCounterScopes !== undefined && r.clearsCounterScopes.length > 0) {
        violations.push({
          ruleIds: [r.ruleId],
          message: `rule "${r.ruleId}" on a cycle in layer "${layer}" must not clear counter scopes [${r.clearsCounterScopes.join(", ")}]`,
        });
      }
    }
  }
}

function validateLayerUncappedSccs(
  layer: HubRuleLayer,
  layerRules: readonly HubTransitionRule[],
  violations: WakeRuleViolation[],
): readonly (readonly string[])[] {
  const uncapped = layerRules.filter((r) => r.maxTriggerCount === null || r.maxTriggerCount < 1);
  for (const r of uncapped) {
    if (r.fromState === r.toState && r.targetRole !== null) {
      violations.push({
        ruleIds: [r.ruleId],
        message: `uncapped waking self-loop in layer "${layer}" (${r.ruleId}: ${r.fromState} -> ${r.toState})`,
      });
    }
  }
  const uncappedSccs = findStronglyConnectedComponents(buildStateAdjacency(uncapped));
  for (const scc of uncappedSccs) {
    if (scc.length < 2) continue;
    const members = new Set(scc);
    const internalRules = uncapped.filter((r) => members.has(r.fromState) && members.has(r.toState));
    if (internalRules.some((r) => r.targetRole !== null)) {
      violations.push({
        ruleIds: internalRules.map((r) => r.ruleId),
        message: `uncapped waking cycle in layer "${layer}" over states [${scc.join(", ")}]`,
      });
    }
  }
  const fullSccs = findStronglyConnectedComponents(buildStateAdjacency(layerRules));
  checkCycleCounterClears(layer, layerRules, fullSccs, violations);
  return fullSccs;
}

export function validateHubRuleTable(rules: readonly HubTransitionRule[]): HubRuleTableValidationResult {
  const violations = validateBasicRuleInvariants(rules);
  const sccsByLayer: Record<HubRuleLayer, readonly (readonly string[])[]> = {
    work_group: [],
    sub_task: [],
    liaison: [],
  };
  for (const layer of HUB_RULE_LAYERS) {
    const layerRules = rules.filter((r) => r.layer === layer);
    sccsByLayer[layer] = validateLayerUncappedSccs(layer, layerRules, violations);
  }
  return { ok: violations.length === 0, graph: { rules, sccsByLayer }, violations };
}

export function assertValidHubRules(rules: readonly HubTransitionRule[]): HubRuleSccGraph {
  const result = validateHubRuleTable(rules);
  if (!result.ok) throw new InvalidWakeRuleTableError(result.violations);
  return result.graph;
}

export function isRegisteredHubTriggerEvent(value: string): value is HubTriggerEvent {
  return HubTriggerEventSchema.safeParse(value).success;
}

export function matchHubRules(
  rules: readonly HubTransitionRule[],
  layer: HubRuleLayer,
  fromState: HubEntityState,
  triggerEvent: HubTriggerEvent,
): readonly HubTransitionRule[] {
  return rules.filter(
    (r) => r.layer === layer && r.fromState === fromState && r.triggerEvent === triggerEvent,
  );
}

/**
 * Stable role-slot key (ADR 0021): binds inbox, alarms, and breakers to a role
 * position (e.g. "this sub-task's worker") rather than a volatile terminal ID.
 */
export function buildRoleSlotKey(params: {
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly role: RoleKind;
}): string {
  if (params.role === "liaison" || params.workGroupId === null) {
    return `slot:proj:${params.projectId}:${params.role}`;
  }
  if (
    params.issueNumber !== null &&
    (params.role === "worker" || params.role === "verifier" || params.role === "diagnostician")
  ) {
    return `slot:wg:${params.workGroupId}:st:${String(params.issueNumber)}:${params.role}`;
  }
  return `slot:wg:${params.workGroupId}:${params.role}`;
}

/**
 * Stable business scope key for rule counters and wake locks (never keys on volatile agentId).
 */
export function buildRuleScopeKey(params: {
  readonly scope: HubCounterScope;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly targetRole: RoleKind | null;
}): string {
  switch (params.scope) {
    case "project":
      return `proj:${params.projectId}`;
    case "work_group":
      return `wg:${params.workGroupId ?? params.projectId}`;
    case "sub_task":
      return `st:${params.workGroupId ?? params.projectId}:${String(params.issueNumber ?? 0)}`;
    case "role_slot":
      return params.targetRole !== null
        ? buildRoleSlotKey({
            projectId: params.projectId,
            workGroupId: params.workGroupId,
            issueNumber: params.issueNumber,
            role: params.targetRole,
          })
        : `wg:${params.workGroupId ?? params.projectId}`;
  }
}

export function buildWakeLockKey(params: {
  readonly ruleId: string;
  readonly scopeKey: string;
  readonly subjectKey: string;
}): string {
  return `${params.ruleId}|${params.scopeKey}|${params.subjectKey}`;
}
