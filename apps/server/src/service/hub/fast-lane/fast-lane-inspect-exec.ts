import type { HubTriggerEvent } from "@orca-board/contract";
import type { HubSectionConfig } from "../../../adapters/config-schema.ts";
import type {
  HubStoragePort,
  StoredFastLaneTask,
  StoredSubTask,
} from "../../../adapters/sqlite-hub-types.ts";
import { inspectMergeGate } from "../../front-gate/merge-gate/merge-gate-evidence.ts";
import { readPullSummary } from "../../front-gate/merge-gate/merge-gate-github-reader.ts";
import type {
  MergeGateRejectCode,
  SealedTestSpec,
} from "../../front-gate/merge-gate/merge-gate-types.ts";
import type { FastLaneHubOptions } from "./fast-lane-types.ts";

export interface FastLaneExecContext {
  readonly hubStore: HubStoragePort;
  readonly config: HubSectionConfig;
  readonly options: FastLaneHubOptions;
  readonly now: () => Date;
}

const DEFAULT_RETRY_BASE_MS = 1_000;
const MAX_RETRY_BACKOFF_MS = 30_000;

function computeBackoffMs(retryCount: number, retryAfterSeconds?: number | null): number {
  if (typeof retryAfterSeconds === "number" && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    return Math.min(MAX_RETRY_BACKOFF_MS, Math.round(retryAfterSeconds * 1_000));
  }
  return Math.min(MAX_RETRY_BACKOFF_MS, DEFAULT_RETRY_BASE_MS * 2 ** Math.max(0, retryCount - 1));
}

export function appendFastLaneEvent(params: {
  readonly ctx: FastLaneExecContext;
  readonly st: StoredSubTask;
  readonly triggerEvent: HubTriggerEvent;
  readonly eventId: string;
  readonly subjectKey: string;
  readonly payload: Readonly<Record<string, unknown>>;
}): void {
  const nowIso = params.ctx.now().toISOString();
  params.ctx.hubStore.runSyncTx(() => {
    params.ctx.hubStore.updateFastLaneTaskMeta({
      workGroupId: params.st.workGroupId,
      issueNumber: params.st.issueNumber,
      actionRetryCount: 0,
      actionNextRetryAt: null,
      updatedAt: nowIso,
    });
    params.ctx.hubStore.appendEvent({
      eventId: params.eventId,
      sourceKey: params.eventId,
      queueKey: `wg:${params.st.workGroupId}`,
      layer: "sub_task",
      triggerEvent: params.triggerEvent,
      projectId: params.st.projectId,
      workGroupId: params.st.workGroupId,
      issueNumber: params.st.issueNumber,
      subjectKey: params.subjectKey,
      payload: params.payload,
      createdAt: nowIso,
    });
  });
}

export function recordTransientOrFail(params: {
  readonly ctx: FastLaneExecContext;
  readonly st: StoredSubTask;
  readonly task: StoredFastLaneTask;
  readonly maxRetries: number;
  readonly commitSha: string;
  readonly prNumber: number;
  readonly retryAfterSeconds?: number | null;
  readonly httpStatus?: number | null;
  readonly phase: "inspect" | "merge";
}): void {
  const nextCount = params.task.actionRetryCount + 1;
  const nowDate = params.ctx.now();
  const nowIso = nowDate.toISOString();
  if (nextCount > params.maxRetries) {
    appendFastLaneEvent({
      ctx: params.ctx,
      st: params.st,
      triggerEvent: "merge_failed",
      eventId: `mf:${params.phase}:${params.st.workGroupId}:${String(params.st.issueNumber)}:${String(params.st.stateEpoch)}:${params.commitSha}`,
      subjectKey: `${String(params.prNumber)}:${params.commitSha}`,
      payload: {
        commitSha: params.commitSha,
        prNumber: params.prNumber,
        reason: "transient_retries_exhausted",
        ...(typeof params.httpStatus === "number" ? { httpStatus: params.httpStatus } : {}),
      },
    });
    return;
  }
  const delayMs = computeBackoffMs(nextCount, params.retryAfterSeconds);
  const nextRetryAt = new Date(nowDate.getTime() + delayMs).toISOString();
  params.ctx.hubStore.updateFastLaneTaskMeta({
    workGroupId: params.st.workGroupId,
    issueNumber: params.st.issueNumber,
    actionRetryCount: nextCount,
    actionNextRetryAt: nextRetryAt,
    updatedAt: nowIso,
  });
}

export function loadSealedAndScope(
  ctx: FastLaneExecContext,
  st: StoredSubTask,
  task: StoredFastLaneTask,
): { readonly sealedTests: readonly SealedTestSpec[]; readonly allowedPaths: readonly string[] } {
  const rows = ctx.hubStore.listSealedAcceptanceTests(st.workGroupId, st.issueNumber);
  const sealedTests: SealedTestSpec[] = rows.map((row) => ({
    path: row.path,
    mode: "100644",
    blobOid: row.blobOid,
    sha256: row.sha256,
  }));
  const merged = new Set<string>([...task.allowedPaths, ...rows.map((r) => r.path)]);
  return { sealedTests, allowedPaths: [...merged] };
}

function mapGateRejectToBlockReason(code: MergeGateRejectCode): string {
  switch (code) {
    case "out_of_scope_file": return "scope_violation";
    case "protected_path": return "protected_path";
    case "too_many_files": return "max_files_exceeded";
    case "sealed_test_mismatch": return "acceptance_tests_tampered";
    case "commit_not_front_gated": return "front_gate_unverified";
    case "head_sha_mismatch": return "head_sha_mismatch";
    case "check_not_success": return "ci_failed";
    case "required_check_missing":
    case "check_incomplete":
    case "evidence_inconsistent":
      return "ci_incomplete";
  }
}

async function precheckPullBeforeInspect(
  ctx: FastLaneExecContext,
  st: StoredSubTask,
  task: StoredFastLaneTask,
  repo: string,
  prNumber: number,
  headSha: string,
): Promise<boolean> {
  const pullRes = await readPullSummary(ctx.options.githubRunApi, repo, prNumber);
  const epoch = String(st.stateEpoch);
  if (!pullRes.ok) {
    if (pullRes.transient === true) {
      recordTransientOrFail({
        ctx, st, task, maxRetries: ctx.config.max_inspect_transient_retries,
        commitSha: headSha, prNumber, phase: "inspect",
      });
      return false;
    }
    appendFastLaneEvent({
      ctx, st, triggerEvent: "merge_gate_blocked",
      eventId: `mgb:pull:${st.workGroupId}:${String(st.issueNumber)}:${epoch}:${headSha}`,
      subjectKey: `${String(prNumber)}:${headSha}`,
      payload: { commitSha: headSha, prNumber, reason: mapGateRejectToBlockReason(pullRes.code) },
    });
    return false;
  }
  if (pullRes.data.merged === true) {
    appendFastLaneEvent({
      ctx, st, triggerEvent: "external_unverified_merge",
      eventId: `eum:inspect:${st.workGroupId}:${String(st.issueNumber)}:${epoch}:${pullRes.data.head.sha}`,
      subjectKey: `${String(prNumber)}:${pullRes.data.head.sha}`,
      payload: {
        prNumber, observedHeadSha: pullRes.data.head.sha,
        expectedCommitSha: headSha, reason: "merged_outside_merging_state",
      },
    });
    return false;
  }
  if (pullRes.data.state !== undefined && pullRes.data.state !== "open") {
    appendFastLaneEvent({
      ctx, st, triggerEvent: "merge_gate_blocked",
      eventId: `mgb:closed:${st.workGroupId}:${String(st.issueNumber)}:${epoch}:${headSha}`,
      subjectKey: `${String(prNumber)}:${headSha}`,
      payload: { commitSha: headSha, prNumber, reason: "pr_not_open" },
    });
    return false;
  }
  return true;
}

export async function runInspectForMergeAction(
  ctx: FastLaneExecContext,
  st: StoredSubTask,
  task: StoredFastLaneTask,
  repo: string,
): Promise<void> {
  if (st.prNumber === null || st.headSha === null) return;
  const prNumber = st.prNumber;
  const headSha = st.headSha;
  if (!(await precheckPullBeforeInspect(ctx, st, task, repo, prNumber, headSha))) return;

  const { sealedTests, allowedPaths } = loadSealedAndScope(ctx, st, task);
  const inspected = await inspectMergeGate({
    runApi: ctx.options.githubRunApi,
    repo, prNumber, expectedCommitSha: headSha, sealedTests, allowedPaths,
    maxFiles: ctx.config.fast_track_max_files,
    requiredChecks: ctx.config.merge_gate_required_checks,
    pushedCommits: ctx.options.pushedCommits,
  });
  const epoch = String(st.stateEpoch);
  if (inspected.ok) {
    const triggerEvent = ctx.config.auto_merge_enabled
      ? "merge_gate_auto_approved"
      : "merge_gate_passed_awaiting_owner";
    appendFastLaneEvent({
      ctx, st, triggerEvent,
      eventId: `mgp:${triggerEvent}:${st.workGroupId}:${String(st.issueNumber)}:${epoch}:${headSha}`,
      subjectKey: `${String(prNumber)}:${headSha}`,
      payload: { commitSha: headSha, prNumber },
    });
    return;
  }
  if (inspected.transient === true) {
    recordTransientOrFail({
      ctx, st, task, maxRetries: ctx.config.max_inspect_transient_retries,
      commitSha: headSha, prNumber, phase: "inspect",
    });
    return;
  }
  appendFastLaneEvent({
    ctx, st, triggerEvent: "merge_gate_blocked",
    eventId: `mgb:gate:${st.workGroupId}:${String(st.issueNumber)}:${epoch}:${headSha}`,
    subjectKey: `${String(prNumber)}:${headSha}`,
    payload: { commitSha: headSha, prNumber, reason: mapGateRejectToBlockReason(inspected.code) },
  });
}
