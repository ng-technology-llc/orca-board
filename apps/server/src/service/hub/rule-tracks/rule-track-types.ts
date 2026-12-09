import type {
  CapabilityName,
  HubTriggerEvent,
  ProjectId,
  RoleKind,
  SubTaskState,
  WakeRuleId,
  WorkGroupId,
  WorkGroupState,
  WorkGroupTrack,
} from "@orca-board/contract";
import type {
  HubLiaisonState,
  HubRoleDesiredState,
  HubRoleSpawnReason,
  HubRuleLayer,
  HubSubTaskDesiredAction,
} from "../../../adapters/sqlite-hub-types.ts";

export type HubCounterScope = "work_group" | "sub_task" | "role_slot" | "project";

export type HubEntityState = WorkGroupState | SubTaskState | HubLiaisonState;

export type HubRuleEffect =
  | {
      readonly kind: "arm_alarm";
      readonly target: "slot";
      readonly role: RoleKind;
    }
  | {
      readonly kind: "cancel_alarms";
      readonly target: "slot";
      readonly role: RoleKind;
    }
  | {
      readonly kind: "cancel_alarms";
      readonly target: "work_group";
    }
  | {
      readonly kind: "set_desired_action";
      readonly action: HubSubTaskDesiredAction | null;
    }
  | {
      readonly kind: "rotate_role_slot";
      readonly role: RoleKind;
      readonly desiredState: HubRoleDesiredState;
      readonly spawnReason?: HubRoleSpawnReason;
    }
  | {
      readonly kind: "release_scope_lock_and_promote";
    };

export interface HubRuleCounterGroupCapTransition {
  readonly toState: HubEntityState;
  readonly alsoTransitionWorkGroupTo?: WorkGroupState;
  readonly targetRole?: RoleKind | null;
  readonly promptTemplateKey?: CapabilityName | null;
  readonly effects?: readonly HubRuleEffect[];
}

export type HubRuleCounterGroupOnCap =
  | "trip_breaker"
  | HubRuleCounterGroupCapTransition;

export interface HubRuleCounterGroup {
  readonly groupKey: string;
  readonly scope: "sub_task" | "work_group";
  readonly maxTriggers: number;
  readonly onCapReached: HubRuleCounterGroupOnCap;
  readonly immediateCapPayloadValues?: {
    readonly field: string;
    readonly values: readonly string[];
  };
}

/**
 * Unified state-machine and wake-rule entry (ADR 0021, ADR 0023).
 * Combines waking transitions (`targetRole !== null`) and non-wake state
 * advancements (`targetRole === null`) in a single declarative table.
 */
export interface HubTransitionRule {
  readonly ruleId: WakeRuleId;
  readonly layer: HubRuleLayer;
  readonly tracks?: readonly WorkGroupTrack[];
  readonly fromState: HubEntityState;
  readonly triggerEvent: HubTriggerEvent;
  readonly toState: HubEntityState;
  readonly targetRole: RoleKind | null;
  readonly promptTemplateKey: CapabilityName | null;
  readonly counterScope: HubCounterScope;
  readonly maxTriggerCount: number | null;
  readonly counterGroup?: HubRuleCounterGroup;
  readonly alsoTransitionWorkGroupTo?: WorkGroupState;
  readonly effects?: readonly HubRuleEffect[];
  readonly clearsCounterScopes?: readonly HubCounterScope[];
  readonly recordAsKnownFact?: boolean;
}

export interface HubRuleAppliedEvent {
  readonly rule: HubTransitionRule;
  readonly layer: HubRuleLayer;
  readonly triggerEvent: HubTriggerEvent;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly subjectKey: string;
  readonly fromState: HubEntityState;
  readonly toState: HubEntityState;
  readonly capReached: boolean;
  readonly payload?: Readonly<Record<string, unknown>>;
}

export type HubRuleAppliedCallback = (event: HubRuleAppliedEvent) => void;

export interface HubRotateRoleSlotEffectInput {
  readonly roleSlotKey: string;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly role: RoleKind;
  readonly desiredState: HubRoleDesiredState;
  readonly spawnReason?: HubRoleSpawnReason;
  readonly nowIso: string;
}

export interface HubReleaseScopeLockEffectInput {
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId;
  readonly nowIso: string;
}

/**
 * Synchronous in-transaction handlers for declarative rule effects whose
 * backing storage belongs to sibling modules (slot rotation / scope locks).
 */
export interface HubRuleEffectHandlers {
  readonly rotateRoleSlotInTx?: (input: HubRotateRoleSlotEffectInput) => void;
  readonly releaseScopeLockAndPromoteInTx?: (
    input: HubReleaseScopeLockEffectInput,
  ) => void;
}

export interface HubRuleValidationOptions {
  readonly effectHandlers?: HubRuleEffectHandlers;
}

export function ruleMatchesTrack(
  rule: HubTransitionRule,
  track: WorkGroupTrack | undefined,
): boolean {
  if (rule.layer === "liaison") return true;
  if (track === undefined) return false;
  return rule.tracks?.includes(track) === true;
}
