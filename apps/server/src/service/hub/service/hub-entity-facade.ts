import type { AgentId, HubAlert, HubAlertId, ProjectId, WorkGroupId } from "@orca-board/contract";
import type { ServerLogger } from "../../../adapters/logger.ts";
import type {
  HubInboxMessage,
  HubStoragePort,
  ListHubAlertsFilter,
  RequestScopeLockRecordResult,
  StoredHubAlarm,
  StoredHubEvent,
  StoredHubRole,
  StoredLiaison,
  StoredSubTask,
  StoredWorkGroup,
} from "../../../adapters/sqlite-hub-types.ts";
import {
  appendDisbandWorkGroupEvent,
  appendIncomingHubEvent,
  appendResetRoleBreakerEvent,
  applyHerdrSignalToWatermark,
  requestScopeLockAtomicInTx,
  upsertArmedTaskAlarm,
  upsertRegisteredRole,
  type HubScopeLockRequestInput,
} from "../hub-service-helpers.ts";
import type {
  HubArmAlarmInput,
  HubEventInput,
  HubHerdrLiveSignal,
  HubLimitsConfig,
  HubRoleRegistrationInput,
  HubSubTaskInitInput,
  HubWorkGroupInitInput,
} from "../hub-types.ts";

export interface HubFacadeDeps {
  readonly hubStore: HubStoragePort;
  readonly limits: HubLimitsConfig;
  readonly logger: ServerLogger;
  readonly now: () => Date;
  readonly isGateOpen: () => boolean;
  readonly drain: () => Promise<void>;
  readonly syncSingleTimer: () => void;
}

export interface HubEntityFacade {
  initWorkGroup(input: HubWorkGroupInitInput): StoredWorkGroup;
  getWorkGroup(workGroupId: WorkGroupId): StoredWorkGroup | null;
  initSubTask(input: HubSubTaskInitInput): StoredSubTask;
  getSubTask(workGroupId: WorkGroupId, issueNumber: number): StoredSubTask | null;
  initLiaison(projectId: ProjectId): StoredLiaison;
  getLiaison(projectId: ProjectId): StoredLiaison | null;
  disbandWorkGroup(workGroupId: WorkGroupId): Promise<void>;
  registerRole(input: HubRoleRegistrationInput): StoredHubRole;
  getRole(roleSlotKey: string): StoredHubRole | null;
  getRoleByAgentId(agentId: AgentId): StoredHubRole | null;
  resetRoleBreaker(params: {
    readonly roleSlotKey: string;
    readonly extendTimeoutMs?: number;
    readonly resetRuleScopeKeys?: readonly string[];
  }): Promise<void>;
  resetRuleCounters(scopeKey: string): void;
  handleEvent(event: HubEventInput): Promise<StoredHubEvent | null>;
  handleHerdrSignal(signal: HubHerdrLiveSignal): Promise<void>;
  listPendingInboxForSlot(roleSlotKey: string): readonly HubInboxMessage[];
  discardInboxForSlot(params: {
    readonly roleSlotKey: string;
    readonly releaseWakeLocks: boolean;
  }): number;
  armTaskAlarm(input: HubArmAlarmInput): StoredHubAlarm;
  cancelTaskAlarm(alarmKey: string): boolean;
  listArmedAlarms(): readonly StoredHubAlarm[];
  listAlerts(filter?: ListHubAlertsFilter): readonly HubAlert[];
  resolveAlert(alertId: HubAlertId): boolean;
  requestScopeLock(input: HubScopeLockRequestInput): Promise<RequestScopeLockRecordResult>;
}

function createEntityStateMethods(deps: HubFacadeDeps) {
  return {
    initWorkGroup(input: HubWorkGroupInitInput): StoredWorkGroup {
      return deps.hubStore.createWorkGroup({
        workGroupId: input.workGroupId,
        projectId: input.projectId,
        issueNumber: input.issueNumber,
        track: input.track,
        state: input.initialState ?? "awaiting_plan",
        preHaltState: null,
        queueHalted: false,
        haltedReason: null,
        archivedAt: null,
        updatedAt: deps.now().toISOString(),
      });
    },
    getWorkGroup: (workGroupId: WorkGroupId): StoredWorkGroup | null =>
      deps.hubStore.getWorkGroup(workGroupId),
    initSubTask(input: HubSubTaskInitInput): StoredSubTask {
      return deps.hubStore.createSubTask({
        workGroupId: input.workGroupId,
        issueNumber: input.issueNumber,
        projectId: input.projectId,
        state: input.initialState ?? "queued",
        preHaltState: null,
        prNumber: null,
        headSha: input.initialHeadSha ?? null,
        desiredAction: null,
        haltedReason: null,
        updatedAt: deps.now().toISOString(),
      });
    },
    getSubTask: (workGroupId: WorkGroupId, issueNumber: number): StoredSubTask | null =>
      deps.hubStore.getSubTask(workGroupId, issueNumber),
    initLiaison(projectId: ProjectId): StoredLiaison {
      return deps.hubStore.ensureLiaison({
        projectId,
        state: "active",
        preHaltState: null,
        queueHalted: false,
        haltedReason: null,
        updatedAt: deps.now().toISOString(),
      });
    },
    getLiaison: (projectId: ProjectId): StoredLiaison | null => deps.hubStore.getLiaison(projectId),
    async disbandWorkGroup(workGroupId: WorkGroupId): Promise<void> {
      const appended = appendDisbandWorkGroupEvent(
        deps.hubStore,
        workGroupId,
        deps.now().toISOString(),
      );
      if (appended && deps.isGateOpen()) {
        await deps.drain();
      }
    },
  };
}

function createRoleAndSignalMethods(deps: HubFacadeDeps) {
  return {
    registerRole(input: HubRoleRegistrationInput): StoredHubRole {
      return upsertRegisteredRole({
        hubStore: deps.hubStore,
        limits: deps.limits,
        input,
        nowDate: deps.now(),
      });
    },
    getRole(roleSlotKey: string): StoredHubRole | null {
      return deps.hubStore.getRole(roleSlotKey);
    },
    getRoleByAgentId(agentId: AgentId): StoredHubRole | null {
      return deps.hubStore.getRoleByAgentId(agentId);
    },
    async resetRoleBreaker(params: {
      readonly roleSlotKey: string;
      readonly extendTimeoutMs?: number;
      readonly resetRuleScopeKeys?: readonly string[];
    }): Promise<void> {
      const appended = appendResetRoleBreakerEvent({
        hubStore: deps.hubStore,
        nowIso: deps.now().toISOString(),
        ...params,
      });
      if (appended && deps.isGateOpen()) {
        await deps.drain();
      }
    },
    resetRuleCounters(scopeKey: string): void {
      deps.hubStore.resetRuleTriggerCounts(scopeKey);
    },
    async handleEvent(event: HubEventInput): Promise<StoredHubEvent | null> {
      const appended = appendIncomingHubEvent(deps.hubStore, event, deps.now().toISOString());
      if (appended === null) {
        deps.logger.warn("hub_event_payload_rejected", {
          eventId: event.eventId,
          triggerEvent: event.triggerEvent,
        });
        return null;
      }
      if (deps.isGateOpen()) {
        await deps.drain();
      }
      return appended;
    },
    async handleHerdrSignal(signal: HubHerdrLiveSignal): Promise<void> {
      applyHerdrSignalToWatermark(deps.hubStore, signal, deps.now().toISOString());
      if (deps.isGateOpen()) {
        await deps.drain();
      }
    },
  };
}

function createInboxAlarmAlertMethods(deps: HubFacadeDeps) {
  return {
    listPendingInboxForSlot(roleSlotKey: string): readonly HubInboxMessage[] {
      return deps.hubStore.listPendingInboxForSlot(roleSlotKey);
    },
    discardInboxForSlot(params: {
      readonly roleSlotKey: string;
      readonly releaseWakeLocks: boolean;
    }): number {
      return deps.hubStore.discardInboxForSlot({
        ...params,
        droppedAtIso: deps.now().toISOString(),
      });
    },
    armTaskAlarm(input: HubArmAlarmInput): StoredHubAlarm {
      const saved = upsertArmedTaskAlarm({
        hubStore: deps.hubStore,
        limits: deps.limits,
        input,
        nowDate: deps.now(),
      });
      deps.syncSingleTimer();
      return saved;
    },
    cancelTaskAlarm(alarmKey: string): boolean {
      const ok = deps.hubStore.cancelAlarm(alarmKey, deps.now().toISOString());
      deps.syncSingleTimer();
      return ok;
    },
    listArmedAlarms(): readonly StoredHubAlarm[] {
      return deps.hubStore.listArmedAlarms();
    },
    listAlerts(filter?: ListHubAlertsFilter): readonly HubAlert[] {
      return deps.hubStore.listHubAlerts(filter);
    },
    resolveAlert(alertId: HubAlertId): boolean {
      return deps.hubStore.resolveHubAlert(alertId, deps.now().toISOString());
    },
    async requestScopeLock(input: HubScopeLockRequestInput): Promise<RequestScopeLockRecordResult> {
      const res = requestScopeLockAtomicInTx(deps.hubStore, input, deps.now().toISOString());
      if (res.newlyAcquired && deps.isGateOpen()) {
        await deps.drain();
      }
      return res;
    },
  };
}

export function createHubEntityFacade(deps: HubFacadeDeps): HubEntityFacade {
  return {
    ...createEntityStateMethods(deps),
    ...createRoleAndSignalMethods(deps),
    ...createInboxAlarmAlertMethods(deps),
  };
}
