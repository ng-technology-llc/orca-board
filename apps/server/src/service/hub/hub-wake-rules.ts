import {
  HubTriggerEventSchema,
  type HubTriggerEvent,
  type ProjectId,
  type RoleKind,
  type WakeRuleViolation,
  type WorkGroupId,
  type WorkGroupTrack,
} from "@orca-board/contract";
import { HUB_RULE_LAYERS, type HubRuleLayer } from "../../adapters/sqlite-hub-types.ts";
import type {
  HubCounterScope,
  HubEntityState,
  HubRuleValidationOptions,
  HubTransitionRule,
} from "./hub-types.ts";
import { ruleMatchesTrack } from "./rule-tracks/rule-track-types.ts";
import {
  isRuleCapped,
  partitionLayerRulesByTrack,
  validateTrackRuleInvariants,
} from "./rule-tracks/rule-tracks-validation.ts";

export type { HubRuleValidationOptions };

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

function buildFullStateAdjacency(rules: readonly HubTransitionRule[]): ReadonlyMap<string, readonly string[]> {
  const adj = new Map<string, string[]>();
  const addEdge = (from: string, to: string): void => {
    if (!adj.has(from)) adj.set(from, []);
    if (!adj.has(to)) adj.set(to, []);
    const out = adj.get(from);
    if (out !== undefined && !out.includes(to)) out.push(to);
  };
  for (const r of rules) {
    addEdge(r.fromState, r.toState);
    if (r.counterGroup !== undefined && typeof r.counterGroup.onCapReached === "object") {
      addEdge(r.fromState, r.counterGroup.onCapReached.toState);
    }
  }
  return adj;
}

function checkCycleCounterClears(
  label: string,
  partitionRules: readonly HubTransitionRule[],
  fullSccs: readonly (readonly string[])[],
  violations: WakeRuleViolation[],
): void {
  for (const scc of fullSccs) {
    const members = new Set(scc);
    for (const r of partitionRules) {
      const inCycle = members.has(r.fromState) && members.has(r.toState) && (scc.length >= 2 || r.fromState === r.toState);
      if (inCycle && r.clearsCounterScopes !== undefined && r.clearsCounterScopes.length > 0) {
        violations.push({
          ruleIds: [r.ruleId],
          message: `rule "${r.ruleId}" on a cycle in layer "${label}" must not clear counter scopes [${r.clearsCounterScopes.join(", ")}]`,
        });
      }
    }
  }
}

function validatePartitionUncappedSccs(
  label: string,
  partitionRules: readonly HubTransitionRule[],
  violations: WakeRuleViolation[],
): readonly (readonly string[])[] {
  const uncapped = partitionRules.filter((r) => !isRuleCapped(r));
  for (const r of uncapped) {
    if (r.fromState === r.toState && r.targetRole !== null) {
      violations.push({
        ruleIds: [r.ruleId],
        message: `uncapped waking self-loop in layer "${label}" (${r.ruleId}: ${r.fromState} -> ${r.toState})`,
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
        message: `uncapped waking cycle in layer "${label}" over states [${scc.join(", ")}]`,
      });
    }
  }
  const fullSccs = findStronglyConnectedComponents(buildFullStateAdjacency(partitionRules));
  checkCycleCounterClears(label, partitionRules, fullSccs, violations);
  return fullSccs;
}

export function validateHubRuleTable(
  rules: readonly HubTransitionRule[],
  options?: HubRuleValidationOptions,
): HubRuleTableValidationResult {
  const violations = validateTrackRuleInvariants(rules, options);
  const sccsByLayer: Record<HubRuleLayer, readonly (readonly string[])[]> = {
    work_group: [],
    sub_task: [],
    liaison: [],
  };
  for (const layer of HUB_RULE_LAYERS) {
    const layerRules = rules.filter((r) => r.layer === layer);
    const allLayerSccs: (readonly string[])[] = [];
    for (const partition of partitionLayerRulesByTrack(layer, layerRules)) {
      allLayerSccs.push(...validatePartitionUncappedSccs(partition.label, partition.rules, violations));
    }
    sccsByLayer[layer] = allLayerSccs;
  }
  return { ok: violations.length === 0, graph: { rules, sccsByLayer }, violations };
}

export function assertValidHubRules(
  rules: readonly HubTransitionRule[],
  options?: HubRuleValidationOptions,
): HubRuleSccGraph {
  const result = validateHubRuleTable(rules, options);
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
  track?: WorkGroupTrack,
): readonly HubTransitionRule[] {
  return rules.filter(
    (r) =>
      r.layer === layer &&
      ruleMatchesTrack(r, track) &&
      r.fromState === fromState &&
      r.triggerEvent === triggerEvent,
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
