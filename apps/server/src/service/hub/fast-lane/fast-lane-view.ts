import type {
  AutoMergeFacts,
  SubTaskSummary,
  TokenBudgetSummary,
  WorkGroupDetail,
  WorkGroupSummary,
} from "@orca-board/contract";
import type { ServerConfig } from "../../../adapters/config.ts";
import type { StoredWorkGroupSpec } from "../../../adapters/sqlite-fast-lane.ts";
import type { StoredSubTask, StoredWorkGroup } from "../../../adapters/sqlite-hub-types.ts";
import type { StoragePort } from "../../../adapters/sqlite-types.ts";
import type { TaskAccountingService } from "../accounting/task-accounting-service.ts";
import { doScopesOverlap } from "../merge-gate/fast-track-bounds.ts";

function emptyAutoMergeFacts(isBugFix: boolean): AutoMergeFacts {
  return {
    commitSha: null,
    ciPassed: false,
    acceptanceTestsIntact: false,
    acceptanceTestsExecutedInCi: false,
    bugReproFailedOnBase: isBugFix ? false : null,
    crossProviderVerified: false,
    verifierPassed: false,
    withinFrozenScope: false,
    frontDeskPassed: false,
    preserveAuthorNoreply: false,
  };
}

function buildTokenBudgetSummary(
  workGroupId: StoredWorkGroup["workGroupId"],
  spec: StoredWorkGroupSpec | null,
  accounting: TaskAccountingService,
  defaultBudget: number,
): TokenBudgetSummary {
  const rec = accounting.getTaskAccounting(workGroupId);
  if (rec !== null) {
    return {
      limitTokens: rec.tokenLedger.budgetLimitTokens,
      usedTokens: rec.tokenLedger.effectiveTokens,
      estimatedTokens: rec.tokenLedger.estimatedTokens,
      cachedReadTokens: rec.tokenLedger.cacheReadInputTokens,
      exceeded: rec.tokenLedger.budgetExceeded,
    };
  }
  return {
    limitTokens: spec?.tokenBudgetLimit ?? defaultBudget,
    usedTokens: 0,
    estimatedTokens: 0,
    cachedReadTokens: 0,
    exceeded: false,
  };
}

function buildSubTaskSummary(params: {
  readonly st: StoredSubTask;
  readonly spec: StoredWorkGroupSpec | null;
  readonly store: StoragePort;
  readonly maxReworkCount: number;
  readonly reworkRounds: number;
}): SubTaskSummary {
  const { st, spec, store, maxReworkCount, reworkRounds } = params;
  const mergeVer = store.fastLane.getMergeVerification(st.workGroupId, st.issueNumber);
  const roles = store.roleRuntime
    .listRoleInstances(true)
    .filter((r) => r.roleInstance.workGroupId === st.workGroupId && r.roleInstance.issueNumber === st.issueNumber);
  const activeWorker = roles.find((r) => r.roleInstance.role === "worker" && r.roleInstance.lifecycleState === "running");
  const activeVerifier = roles.find((r) => r.roleInstance.role === "verifier" && r.roleInstance.lifecycleState === "running");

  return {
    issueNumber: st.issueNumber,
    title: spec?.title ?? `Issue #${String(st.issueNumber)}`,
    state: st.state,
    dependsOnIssueNumbers: [],
    isBugFix: spec?.isBugFix ?? false,
    prNumber: st.prNumber,
    reworkCount: reworkRounds,
    maxReworkCount,
    workerAgentId: activeWorker?.roleInstance.agentId ?? null,
    verifierAgentId: activeVerifier?.roleInstance.agentId ?? null,
    autoMergeFacts: mergeVer?.facts ?? emptyAutoMergeFacts(spec?.isBugFix ?? false),
    updatedAt: st.updatedAt,
  };
}

function computeQueuedBehindIds(store: StoragePort, spec: StoredWorkGroupSpec | null): readonly StoredWorkGroup["workGroupId"][] {
  if (spec === null || spec.scopeLocked) return [];
  const blocking: StoredWorkGroup["workGroupId"][] = [];
  for (const other of store.fastLane.listWorkGroupSpecs(spec.projectId)) {
    if (other.workGroupId === spec.workGroupId || !other.scopeLocked) continue;
    const wg = store.hub.getWorkGroup(other.workGroupId);
    if (wg === null || wg.state === "completed" || wg.state === "disbanded" || wg.state === "halted") continue;
    if (doScopesOverlap(spec.allowedPaths, other.allowedPaths)) {
      blocking.push(other.workGroupId);
    }
  }
  return blocking;
}

export function buildWorkGroupSummary(params: {
  readonly wg: StoredWorkGroup;
  readonly store: StoragePort;
  readonly accounting: TaskAccountingService;
  readonly config: ServerConfig;
}): WorkGroupSummary {
  const { wg, store, accounting, config } = params;
  const spec = store.fastLane.getWorkGroupSpec(wg.workGroupId);
  const subTasks = store.hub.listSubTasks(wg.workGroupId);
  const acct = accounting.getTaskAccounting(wg.workGroupId);
  const maxRework = wg.track === "fast_track" ? config.hub.max_fast_track_rework_rounds : config.hub.max_rework_rounds;
  const pendingQuestions = store.fastLane
    .listRoleQuestions({ workGroupId: wg.workGroupId })
    .some((q) => q.status === "pending");
  const hasPendingMergeApproval = subTasks.some((s) => s.state === "awaiting_owner_merge_approval");

  return {
    workGroupId: wg.workGroupId,
    projectId: wg.projectId,
    issueNumber: wg.issueNumber,
    title: spec?.title ?? `Issue #${String(wg.issueNumber)}`,
    track: wg.track,
    escalatedFromFastTrack: spec?.escalatedFromFastTrack ?? false,
    state: wg.state,
    planRevision: null,
    scopeRevision: spec?.scopeRevision ?? null,
    subTaskCounts: {
      total: subTasks.length,
      merged: subTasks.filter((s) => s.state === "merged").length,
      active: subTasks.filter((s) => s.state !== "merged" && s.state !== "halted" && s.state !== "cancelled" && s.state !== "escalated_to_full_track").length,
      halted: subTasks.filter((s) => s.state === "halted" || s.state === "escalated_to_full_track").length,
    },
    auditRound: 0,
    maxAuditRounds: config.hub.max_audit_rounds,
    reworkCount: acct?.reworkRounds ?? 0,
    maxReworkCount: maxRework,
    tokenBudget: buildTokenBudgetSummary(wg.workGroupId, spec, accounting, config.hub.default_token_budget),
    panelReview: null,
    hasPendingOwnerAction:
      hasPendingMergeApproval || pendingQuestions || wg.state === "awaiting_owner_approval" || wg.state === "halted",
    updatedAt: wg.updatedAt,
  };
}

export function buildWorkGroupDetail(params: {
  readonly wg: StoredWorkGroup;
  readonly store: StoragePort;
  readonly accounting: TaskAccountingService;
  readonly config: ServerConfig;
}): WorkGroupDetail {
  const { wg, store, accounting, config } = params;
  const summary = buildWorkGroupSummary(params);
  const spec = store.fastLane.getWorkGroupSpec(wg.workGroupId);
  const acct = accounting.getTaskAccounting(wg.workGroupId);
  const subTasks = store.hub.listSubTasks(wg.workGroupId).map((st) =>
    buildSubTaskSummary({
      st,
      spec,
      store,
      maxReworkCount: summary.maxReworkCount,
      reworkRounds: acct?.reworkRounds ?? 0,
    }),
  );
  const roles = store.roleRuntime
    .listRoleInstances(true)
    .filter((r) => r.roleInstance.workGroupId === wg.workGroupId)
    .map((r) => r.roleInstance);
  const hubRoles = store.hub.listRoles().filter((r) => r.workGroupId === wg.workGroupId);
  const wakeCount = hubRoles.reduce((acc, r) => acc + r.wakeCount, 0);
  const bypassTurnCount = hubRoles.reduce((acc, r) => acc + r.bypassTurnCount, 0);
  const alarms = store.hub.listArmedAlarms().filter((a) => a.workGroupId === wg.workGroupId);
  const earliestAlarm = alarms.map((a) => a.dueAt).sort()[0] ?? null;

  return {
    summary,
    plan: null,
    frozenScope: spec !== null
      ? {
          scopeRevision: spec.scopeRevision,
          planRevision: 1,
          allowedPaths: [...spec.allowedPaths],
          frozenAt: spec.createdAt,
          approvedByOwner: true,
          locked: spec.scopeLocked,
          queuedBehindWorkGroupIds: [...computeQueuedBehindIds(store, spec)],
        }
      : null,
    pendingScopeChange: null,
    subTasks,
    roles,
    activeAlerts: [...store.hub.listHubAlerts({ workGroupId: wg.workGroupId, unresolvedOnly: true })],
    alarmDeadlineAt: earliestAlarm,
    wakeCount,
    maxWakeCount: config.hub.max_wakes_per_role,
    bypassTurnCount,
    maxBypassTurnCount: config.hub.max_bypass_turns_per_role,
  };
}
