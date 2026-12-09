import type { RebaseMergeOutcome } from "../../../adapters/front-gate/outbound-types.ts";
import type {
  StoredFastLaneTask,
  StoredSubTask,
} from "../../../adapters/sqlite-hub-types.ts";
import { inspectMergeGate } from "../../front-gate/merge-gate/merge-gate-evidence.ts";
import { readPullSummary } from "../../front-gate/merge-gate/merge-gate-github-reader.ts";
import {
  appendFastLaneEvent,
  loadSealedAndScope,
  recordTransientOrFail,
  type FastLaneExecContext,
} from "./fast-lane-inspect-exec.ts";

function mapHardRejectReason(reason: string, status: number | null): string {
  if (status === 403 || reason.includes("403")) return "permission_denied";
  if (reason.startsWith("pull_state_")) return "pr_closed";
  if (status === 405 || reason.startsWith("merge_blocked_") || reason === "merge_not_allowed") {
    return "branch_protection_rejected";
  }
  return "unknown_rejection";
}

function handleAlreadyMergedOutcome(
  ctx: FastLaneExecContext,
  st: StoredSubTask,
  approvedSha: string,
  prNumber: number,
  observedHeadSha: string,
  tag: string,
): void {
  const epoch = String(st.stateEpoch);
  if (observedHeadSha === approvedSha) {
    appendFastLaneEvent({
      ctx, st, triggerEvent: "pr_merged",
      eventId: `pm:${tag}:${st.workGroupId}:${String(st.issueNumber)}:${epoch}:${approvedSha}`,
      subjectKey: `${String(prNumber)}:${approvedSha}`,
      payload: { headSha: approvedSha, prNumber },
    });
    return;
  }
  appendFastLaneEvent({
    ctx, st, triggerEvent: "external_unverified_merge",
    eventId: `eum:${tag}:${st.workGroupId}:${String(st.issueNumber)}:${epoch}:${observedHeadSha}`,
    subjectKey: `${String(prNumber)}:${observedHeadSha}`,
    payload: {
      prNumber, observedHeadSha, expectedCommitSha: approvedSha, reason: "head_sha_mismatch",
    },
  });
}

function handleMergeOutcome(params: {
  readonly ctx: FastLaneExecContext;
  readonly st: StoredSubTask;
  readonly task: StoredFastLaneTask;
  readonly approvedSha: string;
  readonly prNumber: number;
  readonly outcome: RebaseMergeOutcome;
}): void {
  const { ctx, st, task, approvedSha, prNumber, outcome } = params;
  const epoch = String(st.stateEpoch);
  const key = `${String(prNumber)}:${approvedSha}`;
  if (outcome.kind === "merged") {
    appendFastLaneEvent({
      ctx, st, triggerEvent: "pr_merged",
      eventId: `pm:merged:${st.workGroupId}:${String(st.issueNumber)}:${epoch}:${approvedSha}`,
      subjectKey: key, payload: { headSha: approvedSha, prNumber },
    });
    return;
  }
  if (outcome.kind === "already_merged") {
    handleAlreadyMergedOutcome(ctx, st, approvedSha, prNumber, outcome.headSha, "already");
    return;
  }
  if (outcome.kind === "conflict_rework") {
    appendFastLaneEvent({
      ctx, st, triggerEvent: "merge_gate_conflict_rework",
      eventId: `mgc:${st.workGroupId}:${String(st.issueNumber)}:${epoch}:${approvedSha}`,
      subjectKey: key,
      payload: {
        commitSha: approvedSha, prNumber,
        reason: outcome.reason === "head_sha_mismatch" ? "head_sha_drifted" : "merge_conflict",
      },
    });
    return;
  }
  if (outcome.kind === "transient") {
    recordTransientOrFail({
      ctx, st, task, maxRetries: ctx.config.max_merge_transient_retries,
      commitSha: approvedSha, prNumber, retryAfterSeconds: outcome.retryAfterSeconds,
      httpStatus: outcome.status, phase: "merge",
    });
    return;
  }
  appendFastLaneEvent({
    ctx, st, triggerEvent: "merge_failed",
    eventId: `mf:hard:${st.workGroupId}:${String(st.issueNumber)}:${epoch}:${approvedSha}`,
    subjectKey: key,
    payload: {
      commitSha: approvedSha, prNumber,
      reason: mapHardRejectReason(outcome.reason, outcome.status),
      ...(outcome.status !== null ? { httpStatus: outcome.status } : {}),
    },
  });
}

async function precheckPullBeforeMerge(
  ctx: FastLaneExecContext,
  st: StoredSubTask,
  task: StoredFastLaneTask,
  repo: string,
  prNumber: number,
  approvedSha: string,
): Promise<boolean> {
  const epoch = String(st.stateEpoch);
  const pullRes = await readPullSummary(ctx.options.githubRunApi, repo, prNumber);
  if (!pullRes.ok) {
    if (pullRes.transient === true) {
      recordTransientOrFail({
        ctx, st, task, maxRetries: ctx.config.max_merge_transient_retries,
        commitSha: approvedSha, prNumber, phase: "merge",
      });
      return false;
    }
    appendFastLaneEvent({
      ctx, st, triggerEvent: "merge_failed",
      eventId: `mf:pull:${st.workGroupId}:${String(st.issueNumber)}:${epoch}:${approvedSha}`,
      subjectKey: `${String(prNumber)}:${approvedSha}`,
      payload: { commitSha: approvedSha, prNumber, reason: "gate_recheck_failed" },
    });
    return false;
  }
  if (pullRes.data.merged === true) {
    handleAlreadyMergedOutcome(ctx, st, approvedSha, prNumber, pullRes.data.head.sha, "precheck");
    return false;
  }
  if (pullRes.data.state !== undefined && pullRes.data.state !== "open") {
    appendFastLaneEvent({
      ctx, st, triggerEvent: "merge_failed",
      eventId: `mf:closed:${st.workGroupId}:${String(st.issueNumber)}:${epoch}:${approvedSha}`,
      subjectKey: `${String(prNumber)}:${approvedSha}`,
      payload: { commitSha: approvedSha, prNumber, reason: "pr_closed" },
    });
    return false;
  }
  if (pullRes.data.head.sha !== approvedSha) {
    appendFastLaneEvent({
      ctx, st, triggerEvent: "merge_gate_conflict_rework",
      eventId: `mgc:drift:${st.workGroupId}:${String(st.issueNumber)}:${epoch}:${approvedSha}`,
      subjectKey: `${String(prNumber)}:${approvedSha}`,
      payload: { commitSha: approvedSha, prNumber, reason: "head_sha_drifted" },
    });
    return false;
  }
  return true;
}

export async function runExecuteRebaseMergeAction(
  ctx: FastLaneExecContext,
  st: StoredSubTask,
  task: StoredFastLaneTask,
  repo: string,
): Promise<void> {
  const approvedSha = st.approvedCommitSha ?? st.headSha;
  if (st.prNumber === null || approvedSha === null) return;
  const prNumber = st.prNumber;
  if (!(await precheckPullBeforeMerge(ctx, st, task, repo, prNumber, approvedSha))) return;

  const { sealedTests, allowedPaths } = loadSealedAndScope(ctx, st, task);
  const recheck = await inspectMergeGate({
    runApi: ctx.options.githubRunApi,
    repo, prNumber, expectedCommitSha: approvedSha, sealedTests, allowedPaths,
    maxFiles: ctx.config.fast_track_max_files,
    requiredChecks: ctx.config.merge_gate_required_checks,
    pushedCommits: ctx.options.pushedCommits,
  });
  if (!recheck.ok) {
    if (recheck.transient === true) {
      recordTransientOrFail({
        ctx, st, task, maxRetries: ctx.config.max_merge_transient_retries,
        commitSha: approvedSha, prNumber, phase: "merge",
      });
      return;
    }
    appendFastLaneEvent({
      ctx, st, triggerEvent: "merge_failed",
      eventId: `mf:recheck:${st.workGroupId}:${String(st.issueNumber)}:${String(st.stateEpoch)}:${approvedSha}`,
      subjectKey: `${String(prNumber)}:${approvedSha}`,
      payload: { commitSha: approvedSha, prNumber, reason: "gate_recheck_failed" },
    });
    return;
  }
  const outcome = await ctx.options.mergePort.rebaseMerge({
    repo,
    prNumber,
    expectedHeadSha: approvedSha,
  });
  handleMergeOutcome({ ctx, st, task, approvedSha, prNumber, outcome });
}
