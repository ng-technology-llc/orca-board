import type {
  AgentId,
  AgentStatus,
  CapabilityName,
  CircuitBreakerReason,
  HubAlert,
  HubTriggerEvent,
  ProjectId,
  RoleInstanceId,
  RoleKind,
  SubTaskState,
  TerminalId,
  WakeRuleId,
  WorkGroupId,
  WorkGroupState,
  WorkGroupTrack,
} from "@orca-board/contract";
import type {
  HubInboxMessage,
  HubLiaisonState,
  HubRoleSpawnReason,
  HubRuleLayer,
  StoredHubAlarm,
  StoredHubRole,
  StoredSubTask,
  StoredWorkGroup,
} from "../../adapters/sqlite-hub-types.ts";

export type HubCounterScope = "work_group" | "sub_task" | "role_slot" | "project";

export type HubEntityState = WorkGroupState | SubTaskState | HubLiaisonState;

/**
 * Unified state-machine and wake-rule entry (ADR 0021).
 * Combines waking transitions (`targetRole !== null`) and non-wake state
 * advancements (`targetRole === null`) in a single declarative table without
 * hand-written `emitsEvents`.
 */
export interface HubTransitionRule {
  readonly ruleId: WakeRuleId;
  readonly layer: HubRuleLayer;
  readonly fromState: HubEntityState;
  readonly triggerEvent: HubTriggerEvent;
  readonly toState: HubEntityState;
  readonly targetRole: RoleKind | null;
  readonly promptTemplateKey: CapabilityName | null;
  readonly counterScope: HubCounterScope;
  readonly maxTriggerCount: number | null;
  readonly clearsCounterScopes?: readonly HubCounterScope[];
  readonly recordAsKnownFact?: boolean;
}

export interface HubLimitsConfig {
  readonly stuckAlarmMs: number;
  readonly maxWakesPerRole: number;
  readonly roleTimeoutMs: number;
  readonly maxBypassTurnsPerRole: number;
  readonly reconcileTimeoutMs: number;
  readonly probeTimeoutMs?: number;
  readonly maxActionRetries?: number;
  readonly actionRetryBaseMs?: number;
  readonly concurrencyWaitWarnMs?: number;
}

export interface HubTimerHandle {
  cancel(): void;
}

export interface HubTimerScheduler {
  scheduleOnce(delayMs: number, callback: () => void): HubTimerHandle;
}

export interface HubEventInput {
  readonly eventId: string;
  readonly sourceKey?: string | null;
  readonly layer?: HubRuleLayer;
  readonly triggerEvent: HubTriggerEvent;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly subjectKey?: string;
  readonly payload?: Readonly<Record<string, unknown>>;
}

export interface HubCoalescedWakeBatch {
  readonly wakeId: string;
  readonly roleSlotKey: string;
  readonly targetAgentId: AgentId;
  readonly terminalId: TerminalId | null;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly targetRole: RoleKind;
  readonly messageIds: readonly string[];
  readonly ruleIds: readonly WakeRuleId[];
  readonly triggerEvents: readonly HubTriggerEvent[];
  readonly promptTemplateKeys: readonly CapabilityName[];
  readonly messages: readonly HubInboxMessage[];
}

export interface HubWakeDispatchResult {
  readonly delivered: boolean;
  readonly reason?: string;
}

export interface HubAgentRuntimeSnapshot {
  readonly agentId: AgentId;
  readonly terminalId: TerminalId | null;
  readonly status: AgentStatus | "missing";
  readonly busy: boolean;
  readonly turn: number;
  readonly statusChangedAtMs: number | null;
}

export interface HubRespawnRoleParams {
  readonly roleSlotKey: string;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly role: RoleKind;
  readonly spawnReason?: HubRoleSpawnReason;
  readonly allowUnisolatedFallback?: boolean;
  readonly instanceGeneration?: number;
}

export type HubRespawnRoleResult =
  | {
      readonly kind: "spawned";
      readonly agentId: AgentId;
      readonly terminalId: TerminalId | null;
      readonly initialTurn?: number;
      readonly roleInstanceId?: RoleInstanceId;
    }
  | { readonly kind: "deferred_concurrency"; readonly reason?: string }
  | { readonly kind: "transient_error"; readonly reason: string }
  | { readonly kind: "permanent_failure"; readonly code: string; readonly reason?: string };

export interface HubSlotTerminalReconcileResult {
  readonly keptRoleSlotKeys: readonly string[];
  readonly cleanedAgentIds: readonly AgentId[];
}

/**
 * Runtime port implemented by #110 (role spawning / terminal send / stop).
 * Delivery confirmation MUST read the Segment 3 conversation file for `wakeId`
 * rather than trusting terminal turn numbers (ADR 0021).
 */
export interface HubRoleRuntimePort {
  dispatchWake(batch: HubCoalescedWakeBatch): Promise<HubWakeDispatchResult>;
  confirmWakeRead(params: {
    readonly agentId: AgentId;
    readonly wakeId: string;
  }): Promise<boolean>;
  stopRoleForBreaker(params: {
    readonly roleSlotKey: string;
    readonly agentId: AgentId;
    readonly projectId: ProjectId;
    readonly workGroupId: WorkGroupId | null;
    readonly issueNumber: number | null;
    readonly role: RoleKind;
    readonly reason: CircuitBreakerReason;
  }): Promise<void>;
  respawnLostRole?(params: HubRespawnRoleParams): Promise<HubRespawnRoleResult>;
  reconcileSlotTerminals?(params: {
    readonly roles: readonly StoredHubRole[];
    readonly nowIso: string;
  }): Promise<HubSlotTerminalReconcileResult>;
  getAgentRuntimeSnapshot(agentId: AgentId): HubAgentRuntimeSnapshot | null;
}

export interface HubStuckFactSnapshot {
  readonly status: AgentStatus | "missing";
  readonly statusChangedAtMs: number | null;
  readonly processAlive: boolean;
  readonly screenDigest: string | null;
  readonly conversationLastWriteMs: number | null;
}

export type HubStuckFactVerdict =
  | "suspected_stuck"
  | "active_progress"
  | "waiting"
  | "not_working"
  | "process_gone";

export interface HubFactProbePort {
  probeAgentFacts(params: {
    readonly roleSlotKey: string;
    readonly agentId: AgentId;
    readonly terminalId: TerminalId | null;
    readonly projectId: ProjectId;
    readonly workGroupId: WorkGroupId | null;
    readonly issueNumber: number | null;
  }): Promise<HubStuckFactSnapshot>;
}

export interface HubHerdrTerminalSnapshot {
  readonly agentId: AgentId;
  readonly terminalId: TerminalId;
  readonly status: AgentStatus;
  readonly busy: boolean;
  readonly turn: number;
  readonly alive: boolean;
  readonly statusChangedAtMs: number | null;
}

export interface HubGitHubWorkItemSnapshot {
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly layer?: HubRuleLayer;
  readonly prNumber: number | null;
  readonly prMerged: boolean;
  readonly ciStatus: "pending" | "passed" | "failed" | "unknown";
  readonly headSha: string | null;
}

export interface HubExternalSnapshotPort {
  fetchHerdrSnapshot(): Promise<{
    readonly seq: number;
    readonly terminals: readonly HubHerdrTerminalSnapshot[];
  }>;
  fetchGitHubSnapshot(): Promise<readonly HubGitHubWorkItemSnapshot[]>;
}

export interface HubHerdrLiveSignal {
  readonly seq: number;
  readonly kind: "status" | "turn" | "finished" | "removed";
  readonly agentId: AgentId;
  readonly terminalId: TerminalId | null;
  readonly status?: AgentStatus;
  readonly busy?: boolean;
  readonly turn?: number;
  readonly statusChangedAtMs?: number | null;
}

export interface HubWorkGroupInitInput {
  readonly workGroupId: WorkGroupId;
  readonly projectId: ProjectId;
  readonly issueNumber: number;
  readonly track: WorkGroupTrack;
  readonly initialState?: WorkGroupState;
}

export interface HubSubTaskInitInput {
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly projectId: ProjectId;
  readonly initialState?: SubTaskState;
}

export interface HubRoleRegistrationInput {
  readonly roleSlotKey?: string;
  readonly agentId: AgentId;
  readonly terminalId?: TerminalId | null;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly role: RoleKind;
  readonly initialTurn?: number;
  readonly maxWakeCount?: number;
  readonly roleTimeoutMs?: number;
  readonly maxBypassTurnCount?: number;
  readonly allowUnisolatedFallback?: boolean;
}

export interface HubArmAlarmInput {
  readonly alarmKey: string;
  readonly layer?: HubRuleLayer;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly roleSlotKey: string;
  readonly durationMs?: number;
  readonly baseline?: Partial<Pick<
    HubStuckFactSnapshot,
    "statusChangedAtMs" | "screenDigest" | "conversationLastWriteMs"
  >>;
}

export interface HubBoardPushPort {
  onStateSnapshot?(snapshot: {
    readonly workGroups: readonly StoredWorkGroup[];
    readonly subTasks: readonly StoredSubTask[];
    readonly roles: readonly StoredHubRole[];
    readonly alarms: readonly StoredHubAlarm[];
  }): void;
  onAlert?(alert: HubAlert): void;
}

export interface HubReconcileReport {
  readonly round: number;
  readonly snapshotSeq: number;
  readonly syncedTerminals: number;
  readonly syncedGitHubItems: number;
  readonly githubReconcileOk: boolean;
  readonly githubError: string | null;
  readonly settledDispatchingWakes: number;
  readonly skippedStaleWatermarks: number;
  readonly stoppedRoles: readonly string[];
  readonly wokenSlots: readonly string[];
}

export function createNodeTimerScheduler(): HubTimerScheduler {
  return {
    scheduleOnce(delayMs: number, callback: () => void): HubTimerHandle {
      const clampedDelay = Math.max(0, Math.floor(delayMs));
      const handle = setTimeout(callback, clampedDelay);
      handle.unref();
      return {
        cancel(): void {
          clearTimeout(handle);
        },
      };
    },
  };
}
