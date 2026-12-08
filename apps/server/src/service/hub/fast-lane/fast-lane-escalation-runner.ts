import { randomBytes } from "node:crypto";
import { HubAlertIdSchema, type HubAlert, type ProjectId, type RoleKind, type WorkGroupId } from "@orca-board/contract";
import type { FastLaneRelayServiceOptions, FastLaneResult } from "./fast-lane-types.ts";
import { releaseScopeLockAndFindPromotable } from "./scope-lock-queue.ts";
import { advanceStep7Escalation, type Step7EscalationAction, type Step7TriggerReason } from "./step7-escalation.ts";

export interface EscalationRunnerCallbacks {
  readonly spawnAndRegisterRole: (params: {
    readonly projectId: ProjectId;
    readonly workGroupId: WorkGroupId;
    readonly issueNumber: number;
    readonly role: RoleKind;
    readonly allowUnisolatedFallback: boolean;
    readonly handoffReason?: "quota_failover" | "stuck_restart";
    readonly handoffSummary?: string;
  }) => Promise<FastLaneResult<{ readonly roleSlotKey: string }>>;
  readonly stopRolesByFilter: (
    workGroupId: WorkGroupId,
    role: RoleKind | null,
    reason: "completed" | "circuit_breaker" | "owner_requested",
  ) => Promise<void>;
  readonly syncAllWorkGroupTokens: (workGroupId: WorkGroupId) => Promise<boolean>;
  readonly promoteWorkGroup: (workGroupId: WorkGroupId, issueNumber: number) => Promise<void>;
}

export async function runFastTrackEscalation(params: {
  readonly options: FastLaneRelayServiceOptions;
  readonly callbacks: EscalationRunnerCallbacks;
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly reason: string;
  readonly nowIso: string;
}): Promise<void> {
  const { options, callbacks, workGroupId, issueNumber, reason, nowIso } = params;
  const spec = options.store.fastLane.getWorkGroupSpec(workGroupId);
  if (spec === null) return;
  options.store.fastLane.markWorkGroupEscalated(workGroupId, reason, nowIso);
  await options.hub.handleEvent({
    eventId: `fl:st_escalate:${workGroupId}:${String(issueNumber)}:${reason}`,
    layer: "sub_task", triggerEvent: "fast_track_escalated", projectId: spec.projectId,
    workGroupId, issueNumber, subjectKey: reason, payload: { reason },
  });
  await options.hub.handleEvent({
    eventId: `fl:wg_escalate:${workGroupId}:${reason}`,
    layer: "work_group", triggerEvent: "fast_track_escalated", projectId: spec.projectId,
    workGroupId, issueNumber, subjectKey: reason, payload: { reason },
  });
  await callbacks.syncAllWorkGroupTokens(workGroupId);
  await callbacks.stopRolesByFilter(workGroupId, null, "circuit_breaker");
  options.accounting.completeTask(workGroupId, "escalated");
  const alert: HubAlert = {
    alertId: HubAlertIdSchema.parse(`alt:${randomBytes(8).toString("hex")}`),
    kind: "circuit_breaker_tripped", severity: "warning", projectId: spec.projectId,
    workGroupId, issueNumber, agentId: null, createdAt: nowIso, resolvedAt: null,
    params: { reason: "rework_limit", count: 1, limit: 1 },
  };
  options.store.hub.saveHubAlert(alert);
  const promoted = releaseScopeLockAndFindPromotable({
    hubStore: options.store.hub, fastLaneStore: options.store.fastLane,
    projectId: spec.projectId, workGroupId, nowIso,
  });
  for (const next of promoted) await callbacks.promoteWorkGroup(next.workGroupId, next.issueNumber);
}

async function escalateStep7ToOwner(params: {
  readonly options: FastLaneRelayServiceOptions;
  readonly callbacks: EscalationRunnerCallbacks;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly reason: Step7TriggerReason;
  readonly nowIso: string;
}): Promise<void> {
  const { options, callbacks, projectId, workGroupId, issueNumber, reason, nowIso } = params;
  await options.hub.handleEvent({
    eventId: `fl:step7_esc_st:${workGroupId}:${String(issueNumber)}:${reason}`,
    layer: "sub_task", triggerEvent: "step7_escalate_owner", projectId,
    workGroupId, issueNumber, subjectKey: reason,
  });
  await options.hub.handleEvent({
    eventId: `fl:step7_esc_wg:${workGroupId}:${reason}`,
    layer: "work_group", triggerEvent: "step7_escalate_owner", projectId,
    workGroupId, issueNumber, subjectKey: reason,
  });
  await callbacks.stopRolesByFilter(workGroupId, null, "circuit_breaker");
  options.accounting.completeTask(workGroupId, "halted");
  const alertReason = reason === "token_budget_exceeded" ? "token_budget_exceeded" : reason === "rework_limit" ? "rework_limit" : "stuck_after_restart";
  options.store.hub.saveHubAlert({
    alertId: HubAlertIdSchema.parse(`alt:${randomBytes(8).toString("hex")}`),
    kind: "circuit_breaker_tripped", severity: "critical", projectId,
    workGroupId, issueNumber, agentId: null, createdAt: nowIso, resolvedAt: null,
    params: { reason: alertReason, count: 1, limit: 1 },
  });
}

export async function runStep7Trigger(params: {
  readonly options: FastLaneRelayServiceOptions;
  readonly callbacks: EscalationRunnerCallbacks;
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly reason: Step7TriggerReason;
  readonly nowIso: string;
}): Promise<FastLaneResult<{ readonly action: Step7EscalationAction }>> {
  const { options, callbacks, workGroupId, issueNumber, reason, nowIso } = params;
  const spec = options.store.fastLane.getWorkGroupSpec(workGroupId);
  if (spec === null) return { ok: false, code: "WORK_GROUP_NOT_FOUND", workGroupId };
  const step = advanceStep7Escalation({
    fastLaneStore: options.store.fastLane, workGroupId, issueNumber, reason, nowIso,
  });

  if (step.action === "restart_once") {
    await callbacks.stopRolesByFilter(workGroupId, "worker", "circuit_breaker");
    await callbacks.spawnAndRegisterRole({
      projectId: spec.projectId, workGroupId, issueNumber, role: "worker",
      allowUnisolatedFallback: spec.allowUnisolatedFallback,
      handoffReason: "stuck_restart", handoffSummary: `Restarted after ${reason}`,
    });
    await options.hub.handleEvent({
      eventId: `fl:step7_restart:${workGroupId}:${String(issueNumber)}:${reason}`,
      layer: "sub_task", triggerEvent: "step7_restart_requested", projectId: spec.projectId,
      workGroupId, issueNumber, subjectKey: reason,
    });
    return { ok: true, output: { action: step.action } };
  }

  if (step.action === "invoke_diagnostician") {
    await callbacks.spawnAndRegisterRole({
      projectId: spec.projectId, workGroupId, issueNumber, role: "diagnostician",
      allowUnisolatedFallback: spec.allowUnisolatedFallback,
    });
    await options.hub.handleEvent({
      eventId: `fl:step7_diag:${workGroupId}:${String(issueNumber)}:${reason}`,
      layer: "sub_task", triggerEvent: "step7_diagnose_requested", projectId: spec.projectId,
      workGroupId, issueNumber, subjectKey: reason,
    });
    return { ok: true, output: { action: step.action } };
  }

  await escalateStep7ToOwner({
    options, callbacks, projectId: spec.projectId, workGroupId, issueNumber, reason, nowIso,
  });
  return { ok: true, output: { action: step.action } };
}
