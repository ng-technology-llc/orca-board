import type {
  AgentId,
  DecideMergeInput,
  DecideMergeOutput,
  HubAlert,
  HubAlertId,
  Identity,
  ProjectId,
  StartFastLaneInput,
  StartFastLaneOutput,
  SubmitRoleReportInput,
  SubmitRoleReportOutput,
  WorkGroupId,
} from "@orca-board/contract";
import type {
  HubInboxMessage,
  ListHubAlertsFilter,
  RequestScopeLockRecordResult,
  StoredHubAlarm,
  StoredHubEvent,
  StoredHubRole,
  StoredLiaison,
  StoredSubTask,
  StoredWorkGroup,
} from "../../adapters/sqlite-hub-types.ts";
import type { HubScopeLockRequestInput } from "./fast-lane-states/scope-lock-service.ts";
import type {
  HubArmAlarmInput,
  HubEventInput,
  HubHerdrLiveSignal,
  HubReconcileReport,
  HubRoleRegistrationInput,
  HubSubTaskInitInput,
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
  readonly skipStaleWakeCheck?: boolean;
  readonly abandonProbeOnFailure?: boolean;
  readonly prematureDropValidWake?: boolean;
  readonly prematureDropValidDiagWake?: boolean;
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

  // Scope locks
  requestScopeLock(input: HubScopeLockRequestInput): Promise<RequestScopeLockRecordResult>;

  // Fast lane commands
  startFastLane(caller: Identity, input: StartFastLaneInput): Promise<StartFastLaneOutput>;
  submitRoleReport(caller: Identity, input: SubmitRoleReportInput): Promise<SubmitRoleReportOutput>;
  decideMerge(caller: Identity, input: DecideMergeInput): Promise<DecideMergeOutput>;
}
