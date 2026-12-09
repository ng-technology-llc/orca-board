import { randomBytes } from "node:crypto";
import {
  DecideMergeInputSchema,
  StartFastLaneInputSchema,
  SubmitRoleReportInputSchema,
  WorkGroupIdSchema,
  canRoleSubmitReportKind,
  type DecideMergeInput,
  type DecideMergeOutput,
  type Identity,
  type StartFastLaneInput,
  type StartFastLaneOutput,
  type SubmitRoleReportInput,
  type SubmitRoleReportOutput,
} from "@orca-board/contract";
import type { HubSectionConfig } from "../../../adapters/config-schema.ts";
import type { HubStoragePort } from "../../../adapters/sqlite-hub-types.ts";
import { preflightSealedTests } from "../../front-gate/merge-gate/seal-preflight.ts";
import { requestScopeLockAtomicInTx } from "../fast-lane-states/scope-lock-service.ts";
import { handleAcceptanceTestsStaged } from "./fast-lane-seal-write.ts";
import {
  FastLaneCommandError,
  type FastLaneHubOptions,
} from "./fast-lane-types.ts";

export interface FastLaneCommandContext {
  readonly hubStore: HubStoragePort;
  readonly config: HubSectionConfig;
  readonly options: FastLaneHubOptions;
  readonly now: () => Date;
  readonly processSyncAndSchedule: () => Promise<void>;
}

export async function executeStartFastLane(
  ctx: FastLaneCommandContext,
  caller: Identity,
  rawInput: StartFastLaneInput,
): Promise<StartFastLaneOutput> {
  const parsed = StartFastLaneInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new FastLaneCommandError("BAD_REQUEST", parsed.error.issues.map((i) => i.message).join("; "));
  }
  const input = parsed.data;
  const allowedCaller =
    caller.kind === "owner" ||
    (caller.kind === "role" && caller.role === "liaison" && caller.projectId === input.projectId);
  if (!allowedCaller) {
    throw new FastLaneCommandError("FORBIDDEN", "Only owner or project liaison may start a fast lane");
  }
  const preflight = preflightSealedTests({
    testPaths: [],
    allowedPaths: input.allowedPaths,
    maxFiles: ctx.config.fast_track_max_files,
  });
  if (!preflight.ok) {
    throw new FastLaneCommandError("BAD_REQUEST", `${preflight.code}: ${preflight.detail}`);
  }
  const nowIso = ctx.now().toISOString();
  const workGroupId = WorkGroupIdSchema.parse(`m1:wgfl${randomBytes(6).toString("hex")}`);
  const lockRes = ctx.hubStore.runSyncTx(() => {
    ctx.hubStore.createWorkGroup({
      workGroupId, projectId: input.projectId, issueNumber: input.issueNumber,
      track: "fast_track", state: "awaiting_scope_lock", preHaltState: null,
      queueHalted: false, haltedReason: null, archivedAt: null,
      budgetLimitTokens: ctx.config.budget_limit_tokens, updatedAt: nowIso,
    });
    ctx.hubStore.createSubTask({
      workGroupId, issueNumber: input.issueNumber, projectId: input.projectId,
      state: "queued", preHaltState: null, prNumber: null, headSha: null,
      desiredAction: null, approvedCommitSha: null, haltedReason: null, updatedAt: nowIso,
    });
    ctx.hubStore.upsertFastLaneTask({
      workGroupId, issueNumber: input.issueNumber, projectId: input.projectId,
      allowedPaths: preflight.mergedPaths, startedAt: nowIso, updatedAt: nowIso,
    });
    return requestScopeLockAtomicInTx(
      ctx.hubStore,
      { projectId: input.projectId, workGroupId, allowedPaths: preflight.mergedPaths },
      nowIso,
    );
  });
  await ctx.processSyncAndSchedule();
  const st = ctx.hubStore.getSubTask(workGroupId, input.issueNumber);
  return { workGroupId, state: st?.state ?? "queued", scopeLockStatus: lockRes.lock.status };
}

function handleWorkerCompleted(
  ctx: FastLaneCommandContext,
  input: Extract<SubmitRoleReportInput, { readonly kind: "worker_completed" }>,
  nowIso: string,
): void {
  const st = ctx.hubStore.getSubTask(input.workGroupId, input.issueNumber);
  if (st === null) throw new FastLaneCommandError("NOT_FOUND", "Sub-task not found");
  if (st.state !== "working" && st.state !== "rework_required") {
    throw new FastLaneCommandError("CONFLICT", `Sub-task is in "${st.state}", cannot accept worker_completed`);
  }
  const eventId = `wc:${input.workGroupId}:${String(input.issueNumber)}:${String(st.stateEpoch)}:${input.commitSha}`;
  ctx.hubStore.runSyncTx(() => {
    ctx.hubStore.insertFastLaneDecision({
      decisionId: `dec:${randomBytes(8).toString("hex")}`,
      workGroupId: input.workGroupId, issueNumber: input.issueNumber,
      kind: "worker_completed", actorRole: "worker", commitSha: input.commitSha,
      verdict: null, commentText: input.summary, createdAt: nowIso,
    });
    ctx.hubStore.appendEvent({
      eventId, sourceKey: null, queueKey: `wg:${input.workGroupId}`,
      layer: "sub_task", triggerEvent: "worker_completed", projectId: st.projectId,
      workGroupId: input.workGroupId, issueNumber: input.issueNumber,
      subjectKey: `${String(input.prNumber)}:${input.commitSha}`,
      payload: { prNumber: input.prNumber, commitSha: input.commitSha },
      createdAt: nowIso,
    });
  });
}

function handleVerificationCompleted(
  ctx: FastLaneCommandContext,
  input: Extract<SubmitRoleReportInput, { readonly kind: "verification_completed" }>,
  nowIso: string,
): void {
  const st = ctx.hubStore.getSubTask(input.workGroupId, input.issueNumber);
  const task = ctx.hubStore.getFastLaneTask(input.workGroupId, input.issueNumber);
  if (st === null || task === null) throw new FastLaneCommandError("NOT_FOUND", "Fast-lane sub-task not found");
  if (st.state !== "awaiting_verification") {
    throw new FastLaneCommandError("CONFLICT", `Sub-task is in "${st.state}", expected "awaiting_verification"`);
  }
  const pinnedSha = task.pinnedVerifySha ?? st.headSha;
  if (pinnedSha === null || input.commitSha !== pinnedSha) {
    throw new FastLaneCommandError("CONFLICT", "Verification commitSha does not match pinned verification headSha");
  }
  const triggerEvent = input.verdict === "passed" ? "verification_passed" : "verification_rejected";
  const eventId = `ver:${input.verdict}:${input.workGroupId}:${String(input.issueNumber)}:${String(st.stateEpoch)}:${input.commitSha}`;
  ctx.hubStore.runSyncTx(() => {
    ctx.hubStore.insertFastLaneDecision({
      decisionId: `dec:${randomBytes(8).toString("hex")}`,
      workGroupId: input.workGroupId, issueNumber: input.issueNumber,
      kind: "verification_completed", actorRole: "verifier", commitSha: input.commitSha,
      verdict: input.verdict, commentText: input.feedback, createdAt: nowIso,
    });
    ctx.hubStore.appendEvent({
      eventId, sourceKey: null, queueKey: `wg:${input.workGroupId}`,
      layer: "sub_task", triggerEvent, projectId: st.projectId,
      workGroupId: input.workGroupId, issueNumber: input.issueNumber,
      subjectKey: `${String(st.prNumber ?? 0)}:${input.commitSha}`,
      payload: { commitSha: input.commitSha },
      createdAt: nowIso,
    });
  });
}

export async function executeSubmitRoleReport(
  ctx: FastLaneCommandContext,
  caller: Identity,
  rawInput: SubmitRoleReportInput,
): Promise<SubmitRoleReportOutput> {
  const parsed = SubmitRoleReportInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new FastLaneCommandError("BAD_REQUEST", parsed.error.issues.map((i) => i.message).join("; "));
  }
  const input = parsed.data;
  if (caller.kind !== "role" || !canRoleSubmitReportKind(caller.role, input.kind)) {
    throw new FastLaneCommandError("FORBIDDEN", `Caller is not allowed to submit "${input.kind}"`);
  }
  if (caller.workGroupId !== null && caller.workGroupId !== input.workGroupId) {
    throw new FastLaneCommandError("FORBIDDEN", "Caller workGroupId does not match target work group");
  }
  const nowIso = ctx.now().toISOString();
  if (input.kind === "acceptance_tests_staged") handleAcceptanceTestsStaged(ctx, input, nowIso);
  else if (input.kind === "worker_completed") handleWorkerCompleted(ctx, input, nowIso);
  else if (input.kind === "verification_completed") handleVerificationCompleted(ctx, input, nowIso);
  else throw new FastLaneCommandError("BAD_REQUEST", `Unsupported fast-lane report kind "${input.kind}"`);
  await ctx.processSyncAndSchedule();
  return { accepted: true, reportKind: input.kind, recordedAt: nowIso };
}

export async function executeDecideMerge(
  ctx: FastLaneCommandContext,
  caller: Identity,
  rawInput: DecideMergeInput,
): Promise<DecideMergeOutput> {
  if (caller.kind !== "owner") {
    throw new FastLaneCommandError("FORBIDDEN", "Only owner may decide merge");
  }
  const parsed = DecideMergeInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new FastLaneCommandError("BAD_REQUEST", parsed.error.issues.map((i) => i.message).join("; "));
  }
  const input = parsed.data;
  const st = ctx.hubStore.getSubTask(input.workGroupId, input.issueNumber);
  if (st === null) throw new FastLaneCommandError("NOT_FOUND", "Sub-task not found");
  if (st.state !== "awaiting_owner_merge_approval") {
    throw new FastLaneCommandError("CONFLICT", `Sub-task is in "${st.state}", expected "awaiting_owner_merge_approval"`);
  }
  if (st.headSha === null || input.expectedCommitSha !== st.headSha) {
    throw new FastLaneCommandError("CONFLICT", "expectedCommitSha does not match current headSha");
  }
  if (st.prNumber === null) {
    throw new FastLaneCommandError("CONFLICT", "Sub-task has no linked pull request");
  }
  const nowIso = ctx.now().toISOString();
  const triggerEvent = input.decision === "approve" ? "owner_merge_approved" : "owner_merge_rejected";
  const eventId = `omd:${input.decision}:${input.workGroupId}:${String(input.issueNumber)}:${String(st.stateEpoch)}:${input.expectedCommitSha}`;
  const payload = input.decision === "approve"
    ? { expectedCommitSha: input.expectedCommitSha, prNumber: st.prNumber }
    : { expectedCommitSha: input.expectedCommitSha, prNumber: st.prNumber, reason: "rejected_by_owner" as const };
  ctx.hubStore.runSyncTx(() => {
    ctx.hubStore.insertFastLaneDecision({
      decisionId: `dec:${randomBytes(8).toString("hex")}`,
      workGroupId: input.workGroupId, issueNumber: input.issueNumber,
      kind: "owner_merge_decision", actorRole: "owner", commitSha: input.expectedCommitSha,
      verdict: input.decision, commentText: input.comment ?? null, createdAt: nowIso,
    });
    ctx.hubStore.appendEvent({
      eventId, sourceKey: null, queueKey: `wg:${input.workGroupId}`,
      layer: "sub_task", triggerEvent, projectId: st.projectId,
      workGroupId: input.workGroupId, issueNumber: input.issueNumber,
      subjectKey: `${String(st.prNumber)}:${input.expectedCommitSha}`,
      payload, createdAt: nowIso,
    });
  });
  await ctx.processSyncAndSchedule();
  const updated = ctx.hubStore.getSubTask(input.workGroupId, input.issueNumber);
  return {
    accepted: true, workGroupId: input.workGroupId, issueNumber: input.issueNumber,
    decision: input.decision, nextState: updated?.state ?? st.state,
  };
}
