import type {
  AgentId,
  AgentStatus,
  CapabilityName,
  CircuitBreakerReason,
  HubTriggerEvent,
  ProjectId,
  RoleKind,
  SubTaskState,
  TerminalId,
  WakeRuleId,
  WorkGroupId,
  WorkGroupState,
  WorkGroupTrack,
} from "@orca-board/contract";

export const HUB_RULE_LAYERS = ["work_group", "sub_task", "liaison"] as const;
export type HubRuleLayer = (typeof HUB_RULE_LAYERS)[number];

export const HUB_LIAISON_STATES = ["active", "rotating", "halted"] as const;
export type HubLiaisonState = (typeof HUB_LIAISON_STATES)[number];

export const HUB_INTERNAL_EVENTS = [
  "alarm_fact_check_result",
  "owner_breaker_reset",
  "managed_role_lost",
  "action_failed",
  "work_group_disbanded",
] as const;
export type HubInternalEvent = (typeof HUB_INTERNAL_EVENTS)[number];

export type HubStoredTriggerEvent = HubTriggerEvent | HubInternalEvent;

export const HUB_EVENT_STATUSES = ["pending", "processed", "halted", "archived"] as const;
export type HubEventStatus = (typeof HUB_EVENT_STATUSES)[number];

export const HUB_INBOX_STATUSES = [
  "pending",
  "dispatching",
  "sent",
  "delivered",
  "parked",
  "dropped",
] as const;
export type HubInboxStatus = (typeof HUB_INBOX_STATUSES)[number];

export const HUB_ROLE_DESIRED_STATES = ["running", "stopped"] as const;
export type HubRoleDesiredState = (typeof HUB_ROLE_DESIRED_STATES)[number];

export const HUB_ROLE_CONFIRMED_STATES = ["running", "stopped", "lost"] as const;
export type HubRoleConfirmedState = (typeof HUB_ROLE_CONFIRMED_STATES)[number];

export const HUB_ROLE_SPAWN_REASONS = [
  "initial",
  "fresh_generation",
  "stuck_restart",
  "quota_failover",
] as const;
export type HubRoleSpawnReason = (typeof HUB_ROLE_SPAWN_REASONS)[number];

export const HUB_ALARM_STATES = ["armed", "paused_waiting", "fired", "cancelled"] as const;
export type HubAlarmState = (typeof HUB_ALARM_STATES)[number];

export const HUB_SUB_TASK_DESIRED_ACTIONS = [
  "poll_ci",
  "inspect_for_merge",
  "execute_rebase_merge",
] as const;
export type HubSubTaskDesiredAction = (typeof HUB_SUB_TASK_DESIRED_ACTIONS)[number];

export interface AppendHubEventInput {
  readonly eventId: string;
  readonly sourceKey: string | null;
  readonly queueKey: string;
  readonly layer: HubRuleLayer;
  readonly triggerEvent: HubStoredTriggerEvent;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly subjectKey: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export interface StoredHubEvent extends AppendHubEventInput {
  readonly eventSeq: number;
  readonly status: HubEventStatus;
  readonly errorCode: string | null;
  readonly processedAt: string | null;
}

export interface UpsertTerminalWatermarkInput {
  readonly agentId: AgentId;
  readonly terminalId: TerminalId | null;
  readonly status: AgentStatus | "missing";
  readonly busy: boolean;
  readonly alive: boolean;
  readonly lastSeq: number;
  readonly lastTurn: number;
  readonly statusChangedAtMs: number | null;
  readonly updatedAt: string;
}

export interface StoredTerminalWatermark extends UpsertTerminalWatermarkInput {
  readonly processedSeq: number;
  readonly processedTurn: number;
}

export interface StoredKnownFact {
  readonly scopeKey: string;
  readonly factCategory: string;
  readonly commitSha: string;
  readonly factEvent: HubTriggerEvent;
  readonly subjectKey: string;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly observedAt: string;
}

export interface StoredWorkGroup {
  readonly workGroupId: WorkGroupId;
  readonly projectId: ProjectId;
  readonly issueNumber: number;
  readonly track: WorkGroupTrack;
  readonly state: WorkGroupState;
  readonly stateEpoch: number;
  readonly preHaltState: WorkGroupState | null;
  readonly queueHalted: boolean;
  readonly haltedReason: string | null;
  readonly archivedAt: string | null;
  readonly budgetLimitTokens: number | null;
  readonly updatedAt: string;
}

export type UpsertWorkGroupInput = Omit<StoredWorkGroup, "stateEpoch" | "budgetLimitTokens"> & {
  readonly stateEpoch?: number;
  readonly budgetLimitTokens?: number | null;
};

export interface StoredSubTask {
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly projectId: ProjectId;
  readonly state: SubTaskState;
  readonly stateEpoch: number;
  readonly preHaltState: SubTaskState | null;
  readonly prNumber: number | null;
  readonly headSha: string | null;
  readonly desiredAction: HubSubTaskDesiredAction | null;
  readonly approvedCommitSha: string | null;
  readonly haltedReason: string | null;
  readonly updatedAt: string;
}

export type UpsertSubTaskInput = Omit<StoredSubTask, "stateEpoch" | "desiredAction" | "approvedCommitSha"> & {
  readonly stateEpoch?: number;
  readonly desiredAction?: HubSubTaskDesiredAction | null;
  readonly approvedCommitSha?: string | null;
};

export interface StoredLiaison {
  readonly projectId: ProjectId;
  readonly state: HubLiaisonState;
  readonly stateEpoch: number;
  readonly preHaltState: HubLiaisonState | null;
  readonly queueHalted: boolean;
  readonly haltedReason: string | null;
  readonly updatedAt: string;
}

export type UpsertLiaisonInput = Omit<StoredLiaison, "stateEpoch"> & {
  readonly stateEpoch?: number;
};

export interface EnqueueHubInboxInput {
  readonly messageId: string;
  readonly lockKey: string;
  readonly roleSlotKey: string;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly targetRole: RoleKind;
  readonly ruleId: WakeRuleId;
  readonly triggerEvent: HubTriggerEvent;
  readonly promptTemplateKey: CapabilityName;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly status: "pending" | "parked";
  readonly entityStateEpoch?: number;
  readonly createdAt: string;
}

export interface HubInboxMessage extends Omit<EnqueueHubInboxInput, "status" | "entityStateEpoch"> {
  readonly status: HubInboxStatus;
  readonly entityStateEpoch: number;
  readonly wakeId: string | null;
  readonly targetAgentId: AgentId | null;
  readonly deliveredAt: string | null;
  readonly dropReason: string | null;
  readonly droppedAt: string | null;
}

export interface UpsertHubRoleInput {
  readonly roleSlotKey: string;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly role: RoleKind;
  readonly agentId: AgentId | null;
  readonly terminalId: TerminalId | null;
  readonly desiredState: HubRoleDesiredState;
  readonly confirmedState: HubRoleConfirmedState;
  readonly startedAt: string;
  readonly timeoutAt: string;
  readonly wakeCount: number;
  readonly maxWakeCount: number;
  readonly bypassTurnCount: number;
  readonly maxBypassTurnCount: number;
  readonly lastObservedTurn: number;
  readonly expectedHubTurns: number;
  readonly activeHubTurn: boolean;
  readonly trippedReason: CircuitBreakerReason | null;
  readonly trippedAt: string | null;
  readonly actionRetryCount: number;
  readonly nextActionRetryAt: string | null;
  readonly instanceGeneration?: number;
  readonly spawnReason?: HubRoleSpawnReason;
  readonly allowUnisolatedFallback?: boolean;
  readonly waitingSince?: string | null;
  readonly waitWarnedAt?: string | null;
  readonly updatedAt: string;
}

export interface StoredHubRole extends UpsertHubRoleInput {
  readonly instanceGeneration: number;
  readonly spawnReason: HubRoleSpawnReason;
  readonly allowUnisolatedFallback: boolean;
  readonly waitingSince: string | null;
  readonly waitWarnedAt: string | null;
}

export type { InsertRetiringRoleInstanceInput, StoredRetiringRoleInstance } from "./sqlite/sqlite-role-slot-retiring.ts";
export type { RequestScopeLockRecordInput, RequestScopeLockRecordResult, StoredHubScopeLock } from "./sqlite/sqlite-hub-scope-locks-repo.ts";
export type {
  InsertFastLaneDecisionInput, ReplaceSealedTestsInput, SealedAcceptanceTestEntry,
  StoredFastLaneDecision, StoredFastLaneTask, StoredSealedAcceptanceTest,
  UpdateFastLaneTaskMetaInput, UpsertFastLaneTaskInput,
} from "./sqlite/sqlite-fast-lane-repo.ts";

export interface UpsertHubAlarmInput {
  readonly alarmKey: string;
  readonly layer: HubRuleLayer;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly roleSlotKey: string;
  readonly armedAt: string;
  readonly dueAt: string;
  readonly durationMs: number;
  readonly baselineStatusChangedMs: number | null;
  readonly baselineScreenDigest: string | null;
  readonly baselineConversationWriteMs: number | null;
  readonly updatedAt: string;
}

export interface StoredHubAlarm extends UpsertHubAlarmInput {
  readonly state: HubAlarmState;
  readonly generation: number;
  readonly probeRetryCount: number;
  readonly nextProbeAt: string | null;
  readonly firedAt: string | null;
}

export interface UpdateAlarmStateCasInput {
  readonly alarmKey: string;
  readonly expectedGeneration: number;
  readonly nextState: HubAlarmState;
  readonly dueAt?: string;
  readonly baselineStatusChangedMs?: number | null;
  readonly baselineScreenDigest?: string | null;
  readonly baselineConversationWriteMs?: number | null;
  readonly firedAt?: string | null;
  readonly nowIso: string;
}

export interface StoredReconcileMeta {
  readonly desiredRound: number;
  readonly completedRound: number;
  readonly lastSnapshotSeq: number;
  readonly updatedAt: string;
}

export interface ListHubAlertsFilter {
  readonly projectId?: ProjectId;
  readonly workGroupId?: WorkGroupId;
  readonly unresolvedOnly?: boolean;
}
