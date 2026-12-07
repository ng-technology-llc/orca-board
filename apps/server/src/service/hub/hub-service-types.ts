import type { AgentId, HubAlert, HubAlertId, ProjectId, WorkGroupId } from "@orca-board/contract";
import type { ServerLogger } from "../../adapters/logger.ts";
import type { HubStateWritePort } from "../../adapters/sqlite-hub-state-writer.ts";
import type {
  HubInboxMessage,
  HubStoragePort,
  ListHubAlertsFilter,
  StoredHubAlarm,
  StoredHubEvent,
  StoredHubRole,
  StoredLiaison,
  StoredSubTask,
  StoredWorkGroup,
} from "../../adapters/sqlite-hub-types.ts";
import type {
  HubArmAlarmInput,
  HubBoardPushPort,
  HubEventInput,
  HubExternalSnapshotPort,
  HubFactProbePort,
  HubHerdrLiveSignal,
  HubLimitsConfig,
  HubReconcileReport,
  HubRoleRegistrationInput,
  HubRoleRuntimePort,
  HubSubTaskInitInput,
  HubTimerScheduler,
  HubTransitionRule,
  HubWorkGroupInitInput,
} from "./hub-types.ts";
import type { HubRuleSccGraph } from "./hub-wake-rules.ts";

export type HubLiveUnsubscribe = () => Promise<void> | void;

/**
 * Test-only sabotage switches used by permanent mutation self-tests in
 * `hub-simulation.test.ts` to prove the simulation suite catches regressions.
 */
export interface HubTestSabotage {
  readonly dropAllWakes?: boolean;
  readonly dropAllProbes?: boolean;
  readonly splitProcessingTx?: boolean;
  readonly splitStateWriteTx?: boolean;
  readonly splitAlarmFireTx?: boolean;
  readonly splitBreakerResetTx?: boolean;
  readonly skipConfirmWakeRead?: boolean;
  readonly uncoalescedWakes?: boolean;
  readonly skipCircuitBreaker?: boolean;
}

export interface CreateHubServiceOptions {
  readonly hubStore: HubStoragePort;
  readonly stateWriter: HubStateWritePort;
  readonly runtime: HubRoleRuntimePort;
  readonly factProbe: HubFactProbePort;
  readonly externalSnapshot: HubExternalSnapshotPort;
  readonly limits: HubLimitsConfig;
  readonly logger: ServerLogger;
  readonly rules?: readonly HubTransitionRule[];
  readonly now?: () => Date;
  readonly scheduler?: HubTimerScheduler;
  readonly boardPush?: HubBoardPushPort;
  readonly testSabotage?: HubTestSabotage;
  readonly subscribeLiveSources?: (handlers: {
    readonly onEvent: (event: HubEventInput) => Promise<void>;
    readonly onHerdrSignal: (signal: HubHerdrLiveSignal) => Promise<void>;
  }) => Promise<HubLiveUnsubscribe | undefined> | HubLiveUnsubscribe | undefined;
}

export interface HubService {
  readonly ruleGraph: HubRuleSccGraph;
  start(): Promise<HubReconcileReport>;
  reconcileAfterReconnect(): Promise<HubReconcileReport>;
  stop(): Promise<void>;
  isReconciling(): boolean;

  // Entity registration / queries
  initWorkGroup(input: HubWorkGroupInitInput): StoredWorkGroup;
  getWorkGroup(workGroupId: WorkGroupId): StoredWorkGroup | null;
  initSubTask(input: HubSubTaskInitInput): StoredSubTask;
  getSubTask(workGroupId: WorkGroupId, issueNumber: number): StoredSubTask | null;
  initLiaison(projectId: ProjectId): StoredLiaison;
  getLiaison(projectId: ProjectId): StoredLiaison | null;
  disbandWorkGroup(workGroupId: WorkGroupId): Promise<void>;

  // Role slots & breakers
  registerRole(input: HubRoleRegistrationInput): StoredHubRole;
  getRole(roleSlotKey: string): StoredHubRole | null;
  getRoleByAgentId(agentId: AgentId): StoredHubRole | null;
  resetRoleBreaker(params: {
    readonly roleSlotKey: string;
    readonly extendTimeoutMs?: number;
    readonly resetRuleScopeKeys?: readonly string[];
  }): Promise<void>;
  resetRuleCounters(scopeKey: string): void;

  // Event & terminal signal ingestion
  handleEvent(event: HubEventInput): Promise<StoredHubEvent | null>;
  handleHerdrSignal(signal: HubHerdrLiveSignal): Promise<void>;
  drain(): Promise<void>;

  // Inbox & alarms
  listPendingInboxForSlot(roleSlotKey: string): readonly HubInboxMessage[];
  discardInboxForSlot(params: { readonly roleSlotKey: string; readonly releaseWakeLocks: boolean }): number;
  armTaskAlarm(input: HubArmAlarmInput): StoredHubAlarm;
  cancelTaskAlarm(alarmKey: string): boolean;
  listArmedAlarms(): readonly StoredHubAlarm[];

  // Alerts
  listAlerts(filter?: ListHubAlertsFilter): readonly HubAlert[];
  resolveAlert(alertId: HubAlertId): boolean;
}
