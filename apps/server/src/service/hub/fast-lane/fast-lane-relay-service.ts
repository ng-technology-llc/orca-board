import { randomBytes } from "node:crypto";
import {
  RoleReportIdSchema,
  WorkGroupIdSchema,
  canIdentityAccessWorkGroupResource,
  canRoleIdentitySubmitReport,
  canRoleReadReportKind,
  type AnswerRoleQuestionInput,
  type AnswerRoleQuestionOutput,
  type AskRoleQuestionInput,
  type AskRoleQuestionOutput,
  type CreateFastTrackWorkGroupInput,
  type CreateFastTrackWorkGroupOutput,
  type DecideMergeInput,
  type DecideMergeOutput,
  type Identity,
  type ListRoleQuestionsInput,
  type ListRoleQuestionsOutput,
  type ListRoleReportsInput,
  type ListRoleReportsOutput,
  type ListTaskAccountingInput,
  type ListTaskAccountingOutput,
  type ListWorkGroupsInput,
  type ListWorkGroupsOutput,
  type MergePolicy,
  type ProjectId,
  type RecordPostMergeIssueInput,
  type RecordPostMergeIssueOutput,
  type RoleReportRecord,
  type SetMergePolicyInput,
  type SubmitRoleReportInput,
  type SubmitRoleReportOutput,
  type TaskAccountingRecord,
  type WorkGroupDetail,
  type WorkGroupId,
} from "@orca-board/contract";
import { evaluateFastTrackBounds } from "../merge-gate/fast-track-bounds.ts";
import {
  runFastTrackEscalation,
  runStep7Trigger,
  type EscalationRunnerCallbacks,
} from "./fast-lane-escalation-runner.ts";
import { runMergeGateEvaluation, runOwnerMergeDecision, type MergeCoordinatorCallbacks } from "./fast-lane-merge-coordinator.ts";
import { answerFastLaneRoleQuestion, askFastLaneRoleQuestion, listFastLaneRoleQuestions } from "./fast-lane-questions.ts";
import { dispatchFastLaneReport } from "./fast-lane-report-handler.ts";
import {
  dispatchFastLaneScopeAcquired,
  spawnAndRegisterFastLaneRole,
  stopFastLaneRolesByFilter,
  syncFastLaneWorkGroupTokens,
} from "./fast-lane-role-ops.ts";
import type { FastLaneRelayService, FastLaneRelayServiceOptions, FastLaneResult } from "./fast-lane-types.ts";
import { buildWorkGroupDetail, buildWorkGroupSummary } from "./fast-lane-view.ts";
import { tryAcquireScopeLock } from "./scope-lock-queue.ts";
import type { Step7EscalationAction, Step7TriggerReason } from "./step7-escalation.ts";

class FastLaneRelayServiceImpl implements FastLaneRelayService {
  private readonly options: FastLaneRelayServiceOptions;
  private readonly now: () => Date;
  private readonly mergeCallbacks: MergeCoordinatorCallbacks;
  private readonly escalationCallbacks: EscalationRunnerCallbacks;

  constructor(options: FastLaneRelayServiceOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.mergeCallbacks = {
      stopWorkGroupRoles: (wgId, reason) => stopFastLaneRolesByFilter(this.options, wgId, null, reason, this.now().toISOString()),
      syncAllWorkGroupTokens: async (wgId) => { await syncFastLaneWorkGroupTokens(this.options, wgId); },
      promoteWorkGroup: (wgId, issue) => dispatchFastLaneScopeAcquired(this.options, wgId, issue),
      escalateFastTrack: (wgId, issue, reason) => this.escalateFastTrack(wgId, issue, reason),
      isAutoMergeEnabled: () => this.getMergePolicy().autoMergeEnabled,
    };
    this.escalationCallbacks = {
      spawnAndRegisterRole: (p) => spawnAndRegisterFastLaneRole(this.options, p),
      stopRolesByFilter: (wg, role, reason) => stopFastLaneRolesByFilter(this.options, wg, role, reason, this.now().toISOString()),
      syncAllWorkGroupTokens: (wgId) => syncFastLaneWorkGroupTokens(this.options, wgId),
      promoteWorkGroup: (wgId, issue) => dispatchFastLaneScopeAcquired(this.options, wgId, issue),
    };
  }

  private escalateFastTrack(workGroupId: WorkGroupId, issueNumber: number, reason: string): Promise<void> {
    return runFastTrackEscalation({
      options: this.options, callbacks: this.escalationCallbacks,
      workGroupId, issueNumber, reason, nowIso: this.now().toISOString(),
    });
  }

  async createFastTrackWorkGroup(input: CreateFastTrackWorkGroupInput): Promise<FastLaneResult<CreateFastTrackWorkGroupOutput>> {
    const config = this.options.loadLiveConfig();
    const bounds = evaluateFastTrackBounds({ paths: input.allowedPaths, maxFiles: config.hub.fast_track_max_files });
    if (!bounds.eligible) {
      return { ok: false, code: "INVALID_INPUT", field: "allowedPaths", reason: bounds.violations.join(",") };
    }
    const nowIso = this.now().toISOString();
    const workGroupId = WorkGroupIdSchema.parse(`m1:wg-${String(input.issueNumber)}-${randomBytes(4).toString("hex")}`);
    this.options.hub.initWorkGroup({
      workGroupId, projectId: input.projectId, issueNumber: input.issueNumber, track: "fast_track", initialState: "awaiting_scope_lock",
    });
    this.options.hub.initSubTask({
      workGroupId, projectId: input.projectId, issueNumber: input.issueNumber, initialState: "queued",
    });
    const budget = input.tokenBudgetLimit ?? config.hub.default_token_budget;
    this.options.store.fastLane.saveWorkGroupSpec({
      workGroupId, projectId: input.projectId, issueNumber: input.issueNumber,
      title: input.title, goal: input.goal, nonGoals: input.nonGoals, verificationCriteria: input.verificationCriteria,
      allowedPaths: [...input.allowedPaths], isBugFix: input.isBugFix === true, tokenBudgetLimit: budget,
      allowUnisolatedFallback: input.allowUnisolatedFallback === true, escalatedFromFastTrack: false,
      escalationReason: null, scopeLocked: false, scopeRevision: 1, createdAt: nowIso, updatedAt: nowIso,
    });
    this.options.accounting.initializeTask({
      workGroupId, projectId: input.projectId, issueNumber: input.issueNumber, track: "fast_track", budgetLimitTokens: budget,
    });
    const lock = tryAcquireScopeLock({
      hubStore: this.options.store.hub, fastLaneStore: this.options.store.fastLane,
      projectId: input.projectId, workGroupId, allowedPaths: input.allowedPaths, nowIso,
    });
    if (lock.acquired) await dispatchFastLaneScopeAcquired(this.options, workGroupId, input.issueNumber);
    const wg = this.options.hub.getWorkGroup(workGroupId);
    const st = this.options.hub.getSubTask(workGroupId, input.issueNumber);
    return {
      ok: true,
      output: {
        workGroupId, projectId: input.projectId, issueNumber: input.issueNumber, track: "fast_track",
        state: wg?.state ?? "awaiting_scope_lock", subTaskState: st?.state ?? "queued",
        scopeLockAcquired: lock.acquired, queuedBehindWorkGroupIds: [...lock.queuedBehindWorkGroupIds], createdAt: nowIso,
      },
    };
  }

  listWorkGroups(identity: Identity, input: ListWorkGroupsInput): ListWorkGroupsOutput {
    const config = this.options.loadLiveConfig();
    const groups = this.options.store.hub
      .listWorkGroups()
      .filter((wg) => {
        if (input.projectId !== undefined && wg.projectId !== input.projectId) return false;
        if (input.includeDisbanded !== true && wg.state === "disbanded") return false;
        return canIdentityAccessWorkGroupResource(identity, { projectId: wg.projectId, workGroupId: wg.workGroupId, issueNumber: wg.issueNumber }, "bound_project");
      })
      .map((wg) => buildWorkGroupSummary({ wg, store: this.options.store, accounting: this.options.accounting, config }));
    const alerts = this.options.hub.listAlerts({
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      unresolvedOnly: true,
    });
    return { serverTime: this.now().toISOString(), workGroups: groups, activeAlerts: [...alerts] };
  }

  getWorkGroup(identity: Identity, workGroupId: WorkGroupId): FastLaneResult<WorkGroupDetail> {
    const wg = this.options.hub.getWorkGroup(workGroupId);
    if (wg === null) return { ok: false, code: "WORK_GROUP_NOT_FOUND", workGroupId };
    if (!canIdentityAccessWorkGroupResource(identity, { projectId: wg.projectId, workGroupId: wg.workGroupId, issueNumber: wg.issueNumber }, "bound_work_group")) {
      return { ok: false, code: "FORBIDDEN", reason: "work_group_scope_mismatch" };
    }
    return {
      ok: true,
      output: buildWorkGroupDetail({ wg, store: this.options.store, accounting: this.options.accounting, config: this.options.loadLiveConfig() }),
    };
  }

  async submitRoleReport(identity: Identity, input: SubmitRoleReportInput): Promise<FastLaneResult<SubmitRoleReportOutput>> {
    if (identity.kind !== "role") return { ok: false, code: "FORBIDDEN", reason: "role_identity_required" };
    const wg = this.options.hub.getWorkGroup(input.workGroupId);
    if (wg === null) return { ok: false, code: "WORK_GROUP_NOT_FOUND", workGroupId: input.workGroupId };
    if (!canRoleIdentitySubmitReport(identity, input.kind, { projectId: wg.projectId, workGroupId: wg.workGroupId, issueNumber: input.issueNumber })) {
      return { ok: false, code: "ROLE_REPORT_FORBIDDEN_FOR_ROLE", role: identity.role, kind: input.kind };
    }
    const nowIso = this.now().toISOString();
    const reportId = RoleReportIdSchema.parse(`rpt:${randomBytes(8).toString("hex")}`);
    const roleInstanceId = identity.roleInstanceId ?? null;
    const record: RoleReportRecord = {
      reportId, submittedByRole: identity.role, submittedByRoleInstanceId: roleInstanceId, recordedAt: nowIso, payload: input,
    };
    const handled = await dispatchFastLaneReport(
      {
        options: this.options,
        spawnAndRegisterRole: (p) => spawnAndRegisterFastLaneRole(this.options, p),
        stopRolesByFilter: (wgId, role, reason) => stopFastLaneRolesByFilter(this.options, wgId, role, reason, this.now().toISOString()),
        escalateFastTrack: (wgId, issue, reason) => this.escalateFastTrack(wgId, issue, reason),
        triggerStep7: (p) => this.handleStep7Trigger(p),
      },
      input, roleInstanceId, nowIso,
    );
    if (!handled.ok) return handled;
    this.options.store.fastLane.saveRoleReport(record);
    const budgetExceeded = await syncFastLaneWorkGroupTokens(this.options, input.workGroupId);
    if (budgetExceeded) {
      await this.handleStep7Trigger({ workGroupId: input.workGroupId, issueNumber: input.issueNumber, reason: "token_budget_exceeded" });
    }
    if (input.kind === "verification_completed" && input.verdict === "passed" && !budgetExceeded) {
      await this.evaluateMergeGateForSubTask(input.workGroupId, input.issueNumber);
    }
    return {
      ok: true,
      output: {
        reportId, workGroupId: input.workGroupId, kind: input.kind, recordedAt: nowIso,
        resultingWorkGroupState: this.options.hub.getWorkGroup(input.workGroupId)?.state ?? wg.state,
      },
    };
  }

  listRoleReports(identity: Identity, input: ListRoleReportsInput): FastLaneResult<ListRoleReportsOutput> {
    const wg = this.options.hub.getWorkGroup(input.workGroupId);
    if (wg === null) return { ok: false, code: "WORK_GROUP_NOT_FOUND", workGroupId: input.workGroupId };
    if (!canIdentityAccessWorkGroupResource(identity, { projectId: wg.projectId, workGroupId: wg.workGroupId, issueNumber: wg.issueNumber }, "bound_work_group")) {
      return { ok: false, code: "FORBIDDEN", reason: "work_group_scope_mismatch" };
    }
    const reports = this.options.store.fastLane
      .listRoleReports(input.workGroupId, input.kind)
      .filter((r) => identity.kind === "owner" || (identity.kind === "role" && canRoleReadReportKind(identity.role, r.payload.kind)));
    return { ok: true, output: { workGroupId: input.workGroupId, reports: [...reports] } };
  }

  askRoleQuestion(identity: Identity, input: AskRoleQuestionInput): FastLaneResult<AskRoleQuestionOutput> {
    return askFastLaneRoleQuestion(this.options, identity, input, this.now().toISOString());
  }

  listRoleQuestions(identity: Identity, input: ListRoleQuestionsInput): ListRoleQuestionsOutput {
    return listFastLaneRoleQuestions(this.options, identity, input, this.now().toISOString());
  }

  answerRoleQuestion(input: AnswerRoleQuestionInput): Promise<FastLaneResult<AnswerRoleQuestionOutput>> {
    return answerFastLaneRoleQuestion(this.options, input, this.now().toISOString());
  }

  async handleGitHubCiUpdate(params: {
    readonly projectId: ProjectId;
    readonly workGroupId: WorkGroupId;
    readonly issueNumber: number;
    readonly prNumber: number;
    readonly commitSha: string;
    readonly passed: boolean;
  }): Promise<FastLaneResult<{ readonly subTaskState: string }>> {
    const spec = this.options.store.fastLane.getWorkGroupSpec(params.workGroupId);
    const st = this.options.hub.getSubTask(params.workGroupId, params.issueNumber);
    if (spec === null || st === null) return { ok: false, code: "WORK_GROUP_NOT_FOUND", workGroupId: params.workGroupId };
    if (!params.passed) {
      const rework = this.options.accounting.incrementReworkRound(params.workGroupId);
      if (rework > this.options.loadLiveConfig().hub.max_fast_track_rework_rounds) {
        await this.escalateFastTrack(params.workGroupId, params.issueNumber, "ci_failed_exceeded_fast_track");
      } else {
        await this.options.hub.handleEvent({
          eventId: `fl:ci_failed:${params.workGroupId}:${String(params.issueNumber)}:${params.commitSha}:${String(rework)}`,
          layer: "sub_task", triggerEvent: "ci_failed", projectId: params.projectId,
          workGroupId: params.workGroupId, issueNumber: params.issueNumber,
          subjectKey: `${String(params.prNumber)}:${params.commitSha}`,
          payload: { prNumber: params.prNumber, headSha: params.commitSha },
        });
      }
      return { ok: true, output: { subTaskState: this.options.hub.getSubTask(params.workGroupId, params.issueNumber)?.state ?? st.state } };
    }
    const spawned = await spawnAndRegisterFastLaneRole(this.options, {
      projectId: params.projectId, workGroupId: params.workGroupId, issueNumber: params.issueNumber,
      role: "verifier", allowUnisolatedFallback: spec.allowUnisolatedFallback,
    });
    if (!spawned.ok) return spawned;
    await this.options.hub.handleEvent({
      eventId: `fl:ci_passed:${params.workGroupId}:${String(params.issueNumber)}:${params.commitSha}`,
      layer: "sub_task", triggerEvent: "ci_passed", projectId: params.projectId,
      workGroupId: params.workGroupId, issueNumber: params.issueNumber,
      subjectKey: `${String(params.prNumber)}:${params.commitSha}`,
      payload: { prNumber: params.prNumber, headSha: params.commitSha },
    });
    return { ok: true, output: { subTaskState: this.options.hub.getSubTask(params.workGroupId, params.issueNumber)?.state ?? st.state } };
  }

  evaluateMergeGateForSubTask(workGroupId: WorkGroupId, issueNumber: number) {
    return runMergeGateEvaluation({
      options: this.options, callbacks: this.mergeCallbacks, workGroupId, issueNumber, nowIso: this.now().toISOString(),
    });
  }

  decideMerge(input: DecideMergeInput): Promise<FastLaneResult<DecideMergeOutput>> {
    return runOwnerMergeDecision({
      options: this.options, callbacks: this.mergeCallbacks, input, nowIso: this.now().toISOString(),
    });
  }

  getMergePolicy(): MergePolicy {
    const override = this.options.store.fastLane.getMergePolicyOverride();
    if (override !== null) {
      return { autoMergeEnabled: override.autoMergeEnabled, source: "owner_override", updatedAt: override.updatedAt };
    }
    return {
      autoMergeEnabled: this.options.loadLiveConfig().hub.auto_merge_enabled,
      source: "config_default", updatedAt: this.now().toISOString(),
    };
  }

  setMergePolicy(input: SetMergePolicyInput): MergePolicy {
    const saved = this.options.store.fastLane.setMergePolicyOverride(input.autoMergeEnabled, this.now().toISOString());
    return { autoMergeEnabled: saved.autoMergeEnabled, source: "owner_override", updatedAt: saved.updatedAt };
  }

  handleStep7Trigger(params: {
    readonly workGroupId: WorkGroupId;
    readonly issueNumber: number;
    readonly reason: Step7TriggerReason;
  }): Promise<FastLaneResult<{ readonly action: Step7EscalationAction }>> {
    return runStep7Trigger({
      options: this.options, callbacks: this.escalationCallbacks,
      workGroupId: params.workGroupId, issueNumber: params.issueNumber, reason: params.reason, nowIso: this.now().toISOString(),
    });
  }

  getTaskAccounting(workGroupId: WorkGroupId): FastLaneResult<TaskAccountingRecord> {
    const rec = this.options.accounting.getTaskAccounting(workGroupId);
    return rec === null ? { ok: false, code: "WORK_GROUP_NOT_FOUND", workGroupId } : { ok: true, output: rec };
  }

  listTaskAccounting(input: ListTaskAccountingInput): ListTaskAccountingOutput {
    return this.options.accounting.listTaskAccounting(input);
  }

  recordPostMergeIssue(input: RecordPostMergeIssueInput): FastLaneResult<RecordPostMergeIssueOutput> {
    const res = this.options.accounting.recordPostMergeIssue(input);
    return res === null ? { ok: false, code: "WORK_GROUP_NOT_FOUND", workGroupId: input.workGroupId } : { ok: true, output: res };
  }
}

export function createFastLaneRelayService(options: FastLaneRelayServiceOptions): FastLaneRelayService {
  return new FastLaneRelayServiceImpl(options);
}
