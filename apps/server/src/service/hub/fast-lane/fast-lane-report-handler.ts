import { randomBytes } from "node:crypto";
import type {
  ProjectId,
  RoleInstanceId,
  RoleKind,
  SubmitRoleReportInput,
  WorkGroupId,
} from "@orca-board/contract";
import type { StoredWorkGroupSpec } from "../../../adapters/sqlite-fast-lane.ts";
import type { StoredSubTask } from "../../../adapters/sqlite-hub-types.ts";
import { evaluateFastTrackBounds } from "../merge-gate/fast-track-bounds.ts";
import type { FastLaneRelayServiceOptions, FastLaneResult } from "./fast-lane-types.ts";
import type { Step7TriggerReason } from "./step7-escalation.ts";

export interface ReportHandlerDeps {
  readonly options: FastLaneRelayServiceOptions;
  readonly spawnAndRegisterRole: (params: {
    readonly projectId: ProjectId;
    readonly workGroupId: WorkGroupId;
    readonly issueNumber: number;
    readonly role: RoleKind;
    readonly allowUnisolatedFallback: boolean;
  }) => Promise<FastLaneResult<{ readonly roleSlotKey: string }>>;
  readonly stopRolesByFilter: (
    workGroupId: WorkGroupId,
    role: RoleKind | null,
    reason: "completed" | "circuit_breaker" | "owner_requested",
  ) => Promise<void>;
  readonly escalateFastTrack: (workGroupId: WorkGroupId, issueNumber: number, reason: string) => Promise<void>;
  readonly triggerStep7: (params: {
    readonly workGroupId: WorkGroupId;
    readonly issueNumber: number;
    readonly reason: Step7TriggerReason;
  }) => Promise<unknown>;
}

async function handleAcceptanceTestsStaged(
  deps: ReportHandlerDeps,
  spec: StoredWorkGroupSpec,
  st: StoredSubTask,
  input: Extract<SubmitRoleReportInput, { readonly kind: "acceptance_tests_staged" }>,
  roleInstanceId: RoleInstanceId | null,
  nowIso: string,
): Promise<FastLaneResult<void>> {
  if (st.state !== "awaiting_acceptance_tests") {
    return { ok: false, code: "INVALID_WORK_GROUP_STATE", currentState: st.state, reason: "not_awaiting_acceptance_tests" };
  }
  const sealed = deps.options.store.fastLane.sealAcceptanceManifest({
    workGroupId: input.workGroupId, issueNumber: input.issueNumber, commitSha: input.commitSha,
    testFiles: input.testFiles, sealedByRoleInstanceId: roleInstanceId, sealedAt: nowIso,
  });
  if (!sealed) return { ok: false, code: "REPORT_ALREADY_SEALED", workGroupId: input.workGroupId, kind: input.kind };
  await deps.stopRolesByFilter(input.workGroupId, "verifier", "completed");
  const spawned = await deps.spawnAndRegisterRole({
    projectId: spec.projectId, workGroupId: input.workGroupId, issueNumber: input.issueNumber,
    role: "worker", allowUnisolatedFallback: spec.allowUnisolatedFallback,
  });
  if (!spawned.ok) return spawned;
  await deps.options.hub.handleEvent({
    eventId: `fl:tests_staged:${input.workGroupId}:${String(input.issueNumber)}:${input.commitSha}`,
    layer: "sub_task", triggerEvent: "acceptance_tests_staged", projectId: spec.projectId,
    workGroupId: input.workGroupId, issueNumber: input.issueNumber, subjectKey: input.commitSha,
  });
  return { ok: true, output: undefined };
}

async function handleWorkerCompleted(
  deps: ReportHandlerDeps,
  spec: StoredWorkGroupSpec,
  st: StoredSubTask,
  input: Extract<SubmitRoleReportInput, { readonly kind: "worker_completed" }>,
): Promise<FastLaneResult<void>> {
  if (st.state !== "working" && st.state !== "rework_required") {
    return { ok: false, code: "INVALID_WORK_GROUP_STATE", currentState: st.state, reason: "worker_not_active" };
  }
  const maxFiles = deps.options.loadLiveConfig().hub.fast_track_max_files;
  const bounds = evaluateFastTrackBounds({
    paths: input.changedPaths, maxFiles, allowedPaths: spec.allowedPaths,
  });
  if (!bounds.eligible) {
    await deps.escalateFastTrack(input.workGroupId, input.issueNumber, `bounds_exceeded:${bounds.violations.join("|")}`);
    return { ok: true, output: undefined };
  }
  await deps.options.hub.handleEvent({
    eventId: `fl:worker_done:${input.workGroupId}:${String(input.issueNumber)}:${input.commitSha}`,
    layer: "sub_task", triggerEvent: "worker_completed", projectId: spec.projectId,
    workGroupId: input.workGroupId, issueNumber: input.issueNumber,
    subjectKey: `${String(input.prNumber)}:${input.commitSha}`,
    payload: { prNumber: input.prNumber, headSha: input.commitSha },
  });
  return { ok: true, output: undefined };
}

async function handleVerificationCompleted(
  deps: ReportHandlerDeps,
  spec: StoredWorkGroupSpec,
  st: StoredSubTask,
  input: Extract<SubmitRoleReportInput, { readonly kind: "verification_completed" }>,
): Promise<FastLaneResult<void>> {
  if (st.state !== "awaiting_verification") {
    return { ok: false, code: "INVALID_WORK_GROUP_STATE", currentState: st.state, reason: "not_awaiting_verification" };
  }
  await deps.stopRolesByFilter(input.workGroupId, "verifier", "completed");
  if (input.verdict === "rejected") {
    const reworkCount = deps.options.accounting.incrementReworkRound(input.workGroupId);
    if (reworkCount > deps.options.loadLiveConfig().hub.max_fast_track_rework_rounds) {
      await deps.escalateFastTrack(input.workGroupId, input.issueNumber, "rework_exceeded_fast_track");
      return { ok: true, output: undefined };
    }
    await deps.options.hub.handleEvent({
      eventId: `fl:verify_rej:${input.workGroupId}:${String(input.issueNumber)}:${input.commitSha}:${String(reworkCount)}`,
      layer: "sub_task", triggerEvent: "verification_rejected", projectId: spec.projectId,
      workGroupId: input.workGroupId, issueNumber: input.issueNumber,
      subjectKey: `${input.commitSha}:rej:${String(reworkCount)}`, payload: { headSha: input.commitSha },
    });
    return { ok: true, output: undefined };
  }
  await deps.options.hub.handleEvent({
    eventId: `fl:verify_pass:${input.workGroupId}:${String(input.issueNumber)}:${input.commitSha}`,
    layer: "sub_task", triggerEvent: "verification_passed", projectId: spec.projectId,
    workGroupId: input.workGroupId, issueNumber: input.issueNumber,
    subjectKey: input.commitSha, payload: { headSha: input.commitSha },
  });
  return { ok: true, output: undefined };
}

async function handleDiagnosisCompleted(
  deps: ReportHandlerDeps,
  spec: StoredWorkGroupSpec,
  st: StoredSubTask,
  input: Extract<SubmitRoleReportInput, { readonly kind: "diagnosis_completed" }>,
): Promise<FastLaneResult<void>> {
  if (st.state !== "diagnosing") {
    return { ok: false, code: "INVALID_WORK_GROUP_STATE", currentState: st.state, reason: "not_diagnosing" };
  }
  await deps.stopRolesByFilter(input.workGroupId, "diagnostician", "completed");
  if (input.recommendedAction === "retry_worker") {
    await deps.options.hub.handleEvent({
      eventId: `fl:diag_resume:${input.workGroupId}:${String(input.issueNumber)}:${randomBytes(4).toString("hex")}`,
      layer: "sub_task", triggerEvent: "diagnosis_completed", projectId: spec.projectId,
      workGroupId: input.workGroupId, issueNumber: input.issueNumber, subjectKey: input.rootCause,
    });
  } else {
    await deps.triggerStep7({ workGroupId: input.workGroupId, issueNumber: input.issueNumber, reason: "stuck" });
  }
  return { ok: true, output: undefined };
}

export function dispatchFastLaneReport(
  deps: ReportHandlerDeps,
  input: SubmitRoleReportInput,
  roleInstanceId: RoleInstanceId | null,
  nowIso: string,
): Promise<FastLaneResult<void>> {
  const spec = deps.options.store.fastLane.getWorkGroupSpec(input.workGroupId);
  const st = deps.options.hub.getSubTask(input.workGroupId, input.issueNumber);
  if (spec === null || st === null) {
    return Promise.resolve({ ok: false, code: "WORK_GROUP_NOT_FOUND", workGroupId: input.workGroupId });
  }
  switch (input.kind) {
    case "acceptance_tests_staged":
      return handleAcceptanceTestsStaged(deps, spec, st, input, roleInstanceId, nowIso);
    case "worker_completed":
      return handleWorkerCompleted(deps, spec, st, input);
    case "verification_completed":
      return handleVerificationCompleted(deps, spec, st, input);
    case "diagnosis_completed":
      return handleDiagnosisCompleted(deps, spec, st, input);
    case "plan_submitted":
    case "blind_review_completed":
    case "plan_briefing_submitted":
    case "audit_completed":
    case "panel_review_submitted":
    case "panel_synthesis_submitted":
    case "final_delivery_reported":
      return Promise.resolve({
        ok: false, code: "INVALID_WORK_GROUP_STATE", currentState: st.state, reason: "unsupported_fast_lane_report",
      });
  }
}
