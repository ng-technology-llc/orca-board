import { randomBytes } from "node:crypto";
import type { DecideMergeInput, DecideMergeOutput, WorkGroupId } from "@orca-board/contract";
import type { StoredWorkGroupSpec } from "../../../adapters/sqlite-fast-lane.ts";
import type { CommitMergeGateResult } from "../merge-gate/commit-merge-gate.ts";
import { collectMergeGateEvaluation } from "./fast-lane-merge-evidence.ts";
import type { FastLaneRelayServiceOptions, FastLaneResult } from "./fast-lane-types.ts";
import { releaseScopeLockAndFindPromotable } from "./scope-lock-queue.ts";

export interface MergeCoordinatorCallbacks {
  readonly stopWorkGroupRoles: (workGroupId: WorkGroupId, reason: "completed" | "circuit_breaker") => Promise<void>;
  readonly syncAllWorkGroupTokens: (workGroupId: WorkGroupId) => Promise<void>;
  readonly promoteWorkGroup: (workGroupId: WorkGroupId, issueNumber: number) => Promise<void>;
  readonly escalateFastTrack: (workGroupId: WorkGroupId, issueNumber: number, reason: string) => Promise<void>;
  readonly isAutoMergeEnabled: () => boolean;
}

async function finishMergedFastTrackWorkGroup(params: {
  readonly options: FastLaneRelayServiceOptions;
  readonly callbacks: MergeCoordinatorCallbacks;
  readonly spec: StoredWorkGroupSpec;
  readonly prNumber: number;
  readonly commitSha: string;
  readonly mergeCommitSha: string;
  readonly gate: CommitMergeGateResult;
  readonly nowIso: string;
}): Promise<void> {
  const { options, callbacks, spec, prNumber, commitSha, mergeCommitSha, gate, nowIso } = params;
  options.store.fastLane.upsertMergeVerification({
    workGroupId: spec.workGroupId, issueNumber: spec.issueNumber, prNumber,
    facts: gate.facts, approvalStatus: "merged", approvedCommitSha: commitSha,
    mergedAt: nowIso, mergeCommitSha, updatedAt: nowIso,
  });
  await options.hub.handleEvent({
    eventId: `fl:pr_merged:${spec.workGroupId}:${String(spec.issueNumber)}:${commitSha}`,
    layer: "sub_task", triggerEvent: "pr_merged", projectId: spec.projectId,
    workGroupId: spec.workGroupId, issueNumber: spec.issueNumber,
    subjectKey: `${String(prNumber)}:${commitSha}`, payload: { prNumber, headSha: commitSha, mergeCommitSha },
  });
  await options.hub.handleEvent({
    eventId: `fl:completed:${spec.workGroupId}:${commitSha}`,
    layer: "work_group", triggerEvent: "fast_track_completed", projectId: spec.projectId,
    workGroupId: spec.workGroupId, issueNumber: spec.issueNumber,
    subjectKey: commitSha, payload: { mergeCommitSha },
  });
  await callbacks.syncAllWorkGroupTokens(spec.workGroupId);
  await callbacks.stopWorkGroupRoles(spec.workGroupId, "completed");
  options.accounting.completeTask(spec.workGroupId, "completed");
  await options.hub.disbandWorkGroup(spec.workGroupId);
  const promoted = releaseScopeLockAndFindPromotable({
    hubStore: options.store.hub, fastLaneStore: options.store.fastLane,
    projectId: spec.projectId, workGroupId: spec.workGroupId, nowIso,
  });
  for (const next of promoted) await callbacks.promoteWorkGroup(next.workGroupId, next.issueNumber);
}

export async function runMergeGateEvaluation(params: {
  readonly options: FastLaneRelayServiceOptions;
  readonly callbacks: MergeCoordinatorCallbacks;
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly nowIso: string;
}): Promise<FastLaneResult<{ readonly subTaskState: string; readonly merged: boolean; readonly blockingReasons: readonly string[] }>> {
  const { options, callbacks, workGroupId, issueNumber, nowIso } = params;
  const spec = options.store.fastLane.getWorkGroupSpec(workGroupId);
  const st = options.hub.getSubTask(workGroupId, issueNumber);
  if (spec === null || st === null) return { ok: false, code: "WORK_GROUP_NOT_FOUND", workGroupId };
  if (st.state !== "awaiting_merge" || st.prNumber === null || st.headSha === null) {
    return { ok: false, code: "INVALID_WORK_GROUP_STATE", currentState: st.state, reason: "sub_task_not_awaiting_merge" };
  }
  const projectRepo = options.frontGateStore.getProjectRepo(spec.projectId);
  if (projectRepo === null) {
    return { ok: false, code: "INVALID_WORK_GROUP_STATE", currentState: st.state, reason: "project_repo_not_registered" };
  }
  const evalRes = await collectMergeGateEvaluation({
    options, spec, repo: projectRepo.githubRepo, prNumber: st.prNumber, expectedCommitSha: st.headSha,
  });
  if (!evalRes.ok) return { ok: false, code: "INVALID_WORK_GROUP_STATE", currentState: st.state, reason: evalRes.reason };
  const { gate } = evalRes;
  if (!gate.canMerge) {
    options.store.fastLane.upsertMergeVerification({
      workGroupId, issueNumber, prNumber: st.prNumber, facts: gate.facts,
      approvalStatus: "none", approvedCommitSha: null, mergedAt: null, mergeCommitSha: null, updatedAt: nowIso,
    });
    return { ok: true, output: { subTaskState: st.state, merged: false, blockingReasons: gate.blockingReasons } };
  }
  if (!callbacks.isAutoMergeEnabled() && options.mergeGateSabotage?.skipOwnerApprovalGate !== true) {
    options.store.fastLane.upsertMergeVerification({
      workGroupId, issueNumber, prNumber: st.prNumber, facts: gate.facts,
      approvalStatus: "pending_owner", approvedCommitSha: null, mergedAt: null, mergeCommitSha: null, updatedAt: nowIso,
    });
    await options.hub.handleEvent({
      eventId: `fl:await_owner_merge:${workGroupId}:${String(issueNumber)}:${st.headSha}`,
      layer: "sub_task", triggerEvent: "merge_gate_passed_awaiting_owner", projectId: spec.projectId,
      workGroupId, issueNumber, subjectKey: `${String(st.prNumber)}:${st.headSha}`,
      payload: { prNumber: st.prNumber, headSha: st.headSha },
    });
    return {
      ok: true,
      output: { subTaskState: options.hub.getSubTask(workGroupId, issueNumber)?.state ?? st.state, merged: false, blockingReasons: [] },
    };
  }
  const merged = await options.githubMergeGate.executeRebaseMerge({
    repo: projectRepo.githubRepo, prNumber: st.prNumber, expectedHeadSha: st.headSha,
  });
  if (!merged.ok) return { ok: false, code: "INVALID_WORK_GROUP_STATE", currentState: st.state, reason: merged.reason };
  await finishMergedFastTrackWorkGroup({
    options, callbacks, spec, prNumber: st.prNumber, commitSha: st.headSha,
    mergeCommitSha: merged.mergeCommitSha, gate, nowIso,
  });
  return { ok: true, output: { subTaskState: "merged", merged: true, blockingReasons: [] } };
}

async function handleOwnerMergeReject(params: {
  readonly options: FastLaneRelayServiceOptions;
  readonly callbacks: MergeCoordinatorCallbacks;
  readonly spec: StoredWorkGroupSpec;
  readonly input: DecideMergeInput;
  readonly storedFacts: CommitMergeGateResult["facts"] | undefined;
  readonly nowIso: string;
}): Promise<FastLaneResult<DecideMergeOutput>> {
  const { options, callbacks, spec, input, storedFacts, nowIso } = params;
  const reworkCount = options.accounting.incrementReworkRound(input.workGroupId);
  if (reworkCount > options.loadLiveConfig().hub.max_fast_track_rework_rounds) {
    await callbacks.escalateFastTrack(input.workGroupId, input.issueNumber, "owner_merge_rejected_exceeded_fast_track");
  } else {
    await options.hub.handleEvent({
      eventId: `fl:owner_merge_rejected:${input.workGroupId}:${input.expectedCommitSha}:${String(reworkCount)}`,
      layer: "sub_task", triggerEvent: "owner_merge_rejected", projectId: spec.projectId,
      workGroupId: input.workGroupId, issueNumber: input.issueNumber,
      subjectKey: `${input.expectedCommitSha}:rej:${String(reworkCount)}`,
      payload: { headSha: input.expectedCommitSha, comment: input.comment ?? "" },
    });
  }
  const nextSt = options.hub.getSubTask(input.workGroupId, input.issueNumber);
  const nextWg = options.hub.getWorkGroup(input.workGroupId);
  return {
    ok: true,
    output: {
      workGroupId: input.workGroupId, issueNumber: input.issueNumber, commitSha: input.expectedCommitSha,
      decision: "reject", subTaskState: nextSt?.state ?? "rework_required",
      workGroupState: nextWg?.state ?? "executing", merged: false, mergeCommitSha: null,
      autoMergeFacts: storedFacts ?? {
        commitSha: input.expectedCommitSha, ciPassed: false, acceptanceTestsIntact: false,
        bugReproFailedOnBase: null, crossProviderVerified: false, verifierPassed: false,
        withinFrozenScope: false, frontDeskPassed: false, preserveAuthorNoreply: false,
      },
      decidedAt: nowIso,
    },
  };
}

async function handleOwnerMergeApprove(params: {
  readonly options: FastLaneRelayServiceOptions;
  readonly callbacks: MergeCoordinatorCallbacks;
  readonly spec: StoredWorkGroupSpec;
  readonly prNumber: number;
  readonly input: DecideMergeInput;
  readonly nowIso: string;
}): Promise<FastLaneResult<DecideMergeOutput>> {
  const { options, callbacks, spec, prNumber, input, nowIso } = params;
  const projectRepo = options.frontGateStore.getProjectRepo(spec.projectId);
  if (projectRepo === null) {
    return { ok: false, code: "INVALID_WORK_GROUP_STATE", currentState: "awaiting_owner_merge_approval", reason: "project_repo_missing" };
  }
  const recheck = await collectMergeGateEvaluation({
    options, spec, repo: projectRepo.githubRepo, prNumber, expectedCommitSha: input.expectedCommitSha,
  });
  if (!recheck.ok || !recheck.gate.canMerge) {
    return {
      ok: false, code: "INVALID_WORK_GROUP_STATE", currentState: "awaiting_owner_merge_approval",
      reason: recheck.ok ? recheck.gate.blockingReasons.join(",") : recheck.reason,
    };
  }
  await options.hub.handleEvent({
    eventId: `fl:owner_merge_approved:${input.workGroupId}:${input.expectedCommitSha}`,
    layer: "sub_task", triggerEvent: "owner_merge_approved", projectId: spec.projectId,
    workGroupId: input.workGroupId, issueNumber: input.issueNumber,
    subjectKey: `${String(prNumber)}:${input.expectedCommitSha}`,
    payload: { prNumber, headSha: input.expectedCommitSha },
  });
  const merged = await options.githubMergeGate.executeRebaseMerge({
    repo: projectRepo.githubRepo, prNumber, expectedHeadSha: input.expectedCommitSha,
  });
  if (!merged.ok) return { ok: false, code: "INVALID_WORK_GROUP_STATE", currentState: "awaiting_merge", reason: merged.reason };
  await finishMergedFastTrackWorkGroup({
    options, callbacks, spec, prNumber, commitSha: input.expectedCommitSha,
    mergeCommitSha: merged.mergeCommitSha, gate: recheck.gate, nowIso,
  });
  return {
    ok: true,
    output: {
      workGroupId: input.workGroupId, issueNumber: input.issueNumber, commitSha: input.expectedCommitSha,
      decision: "approve", subTaskState: "merged", workGroupState: "disbanded",
      merged: true, mergeCommitSha: merged.mergeCommitSha, autoMergeFacts: recheck.gate.facts, decidedAt: nowIso,
    },
  };
}

export async function runOwnerMergeDecision(params: {
  readonly options: FastLaneRelayServiceOptions;
  readonly callbacks: MergeCoordinatorCallbacks;
  readonly input: DecideMergeInput;
  readonly nowIso: string;
}): Promise<FastLaneResult<DecideMergeOutput>> {
  const { options, callbacks, input, nowIso } = params;
  const spec = options.store.fastLane.getWorkGroupSpec(input.workGroupId);
  const st = options.hub.getSubTask(input.workGroupId, input.issueNumber);
  if (spec === null || st === null) return { ok: false, code: "WORK_GROUP_NOT_FOUND", workGroupId: input.workGroupId };
  if (st.state !== "awaiting_owner_merge_approval") {
    return { ok: false, code: "INVALID_WORK_GROUP_STATE", currentState: st.state, reason: "not_awaiting_owner_merge_approval" };
  }
  const stored = options.store.fastLane.getMergeVerification(input.workGroupId, input.issueNumber);
  const actualSha = stored?.facts.commitSha ?? st.headSha ?? "";
  if (actualSha.toLowerCase() !== input.expectedCommitSha.toLowerCase()) {
    return { ok: false, code: "PLAN_REVISION_CONFLICT", expected: input.expectedCommitSha, actual: actualSha };
  }
  options.accounting.recordOwnerIntervention({
    workGroupId: input.workGroupId,
    interventionKey: `merge_decision:${input.workGroupId}:${input.expectedCommitSha}:${input.decision}:${randomBytes(4).toString("hex")}`,
    kind: "merge_decision", detail: input.decision,
  });
  if (input.decision === "reject") {
    return handleOwnerMergeReject({ options, callbacks, spec, input, storedFacts: stored?.facts, nowIso });
  }
  if (st.prNumber === null) {
    return { ok: false, code: "INVALID_WORK_GROUP_STATE", currentState: st.state, reason: "pr_number_missing" };
  }
  return handleOwnerMergeApprove({ options, callbacks, spec, prNumber: st.prNumber, input, nowIso });
}
