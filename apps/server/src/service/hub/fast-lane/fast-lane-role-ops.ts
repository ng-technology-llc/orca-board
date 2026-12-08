import type { ProjectId, RoleKind, WorkGroupId } from "@orca-board/contract";
import { buildRoleSlotKey } from "../hub-wake-rules.ts";
import type { FastLaneRelayServiceOptions, FastLaneResult } from "./fast-lane-types.ts";

export async function spawnAndRegisterFastLaneRole(
  options: FastLaneRelayServiceOptions,
  params: {
    readonly projectId: ProjectId;
    readonly workGroupId: WorkGroupId;
    readonly issueNumber: number;
    readonly role: RoleKind;
    readonly allowUnisolatedFallback: boolean;
    readonly handoffReason?: "quota_failover" | "stuck_restart";
    readonly handoffSummary?: string;
  },
): Promise<FastLaneResult<{ readonly roleSlotKey: string }>> {
  const res = await options.roleControl.spawnRole(
    {
      projectId: params.projectId,
      workGroupId: params.workGroupId,
      issueNumber: params.issueNumber,
      role: params.role,
      allowUnisolatedFallback: params.allowUnisolatedFallback,
      ...(params.handoffReason !== undefined ? { handoffReason: params.handoffReason } : {}),
    },
    params.handoffSummary !== undefined ? { handoffSummary: params.handoffSummary } : undefined,
  );
  if (!res.ok) {
    if (res.code === "ROLE_CONCURRENCY_LIMIT_REACHED") {
      return { ok: false, code: "ROLE_CONCURRENCY_LIMIT_REACHED", role: res.role ?? params.role, limit: res.limit ?? 3 };
    }
    return { ok: false, code: "INVALID_WORK_GROUP_STATE", currentState: "executing", reason: res.code };
  }
  const inst = res.output.roleInstance;
  const roleSlotKey = buildRoleSlotKey({
    projectId: params.projectId, workGroupId: params.workGroupId, issueNumber: params.issueNumber, role: params.role,
  });
  options.hub.registerRole({
    roleSlotKey, agentId: inst.agentId, terminalId: inst.terminalId,
    projectId: params.projectId, workGroupId: params.workGroupId, issueNumber: params.issueNumber, role: params.role,
  });
  options.hub.armTaskAlarm({
    alarmKey: `alarm:${params.workGroupId}:${String(params.issueNumber)}:${params.role}`,
    layer: "sub_task", projectId: params.projectId, workGroupId: params.workGroupId,
    issueNumber: params.issueNumber, roleSlotKey,
  });
  return { ok: true, output: { roleSlotKey } };
}

export async function stopFastLaneRolesByFilter(
  options: FastLaneRelayServiceOptions,
  workGroupId: WorkGroupId,
  role: RoleKind | null,
  reason: "completed" | "circuit_breaker" | "owner_requested",
  nowIso: string,
): Promise<void> {
  const active = options.store.roleRuntime
    .listRoleInstances(false)
    .filter((r) => r.roleInstance.workGroupId === workGroupId && (role === null || r.roleInstance.role === role));
  for (const rec of active) {
    await options.roleControl.stopRole({ roleInstanceId: rec.roleInstance.roleInstanceId, reason });
    const slot = buildRoleSlotKey({
      projectId: rec.roleInstance.projectId, workGroupId: rec.roleInstance.workGroupId,
      issueNumber: rec.roleInstance.issueNumber, role: rec.roleInstance.role,
    });
    options.hub.cancelTaskAlarm(`alarm:${workGroupId}:${String(rec.roleInstance.issueNumber ?? 0)}:${rec.roleInstance.role}`);
    options.store.hub.cancelAlarmsForSlot(slot, nowIso);
  }
}

export async function syncFastLaneWorkGroupTokens(
  options: FastLaneRelayServiceOptions,
  workGroupId: WorkGroupId,
): Promise<boolean> {
  if (options.roleControl.readRoleConversationText === undefined) return false;
  let exceeded = false;
  const records = options.store.roleRuntime
    .listRoleInstances(true)
    .filter((r) => r.roleInstance.workGroupId === workGroupId);
  for (const rec of records) {
    const text = await options.roleControl.readRoleConversationText({
      agentId: rec.roleInstance.agentId, provider: rec.roleInstance.provider,
      machineCode: rec.roleInstance.machineCode, hcMachineName: rec.stagedMachineName,
    });
    if (text === null) continue;
    const syncRes = options.accounting.syncRoleConversationUsage({
      workGroupId, agentId: rec.roleInstance.agentId, role: rec.roleInstance.role,
      provider: rec.roleInstance.provider, conversationText: text,
    });
    if (syncRes?.budgetExceeded === true) exceeded = true;
  }
  return exceeded;
}

export async function dispatchFastLaneScopeAcquired(
  options: FastLaneRelayServiceOptions,
  workGroupId: WorkGroupId,
  issueNumber: number,
): Promise<void> {
  const spec = options.store.fastLane.getWorkGroupSpec(workGroupId);
  if (spec === null) return;
  await spawnAndRegisterFastLaneRole(options, {
    projectId: spec.projectId, workGroupId, issueNumber, role: "verifier",
    allowUnisolatedFallback: spec.allowUnisolatedFallback,
  });
  const subjectKey = `${workGroupId}:${String(issueNumber)}:scope`;
  await options.hub.handleEvent({
    eventId: `fl:wg_scope:${workGroupId}:${String(issueNumber)}`, layer: "work_group",
    triggerEvent: "scope_lock_acquired", projectId: spec.projectId, workGroupId, issueNumber, subjectKey,
  });
  await options.hub.handleEvent({
    eventId: `fl:st_scope:${workGroupId}:${String(issueNumber)}`, layer: "sub_task",
    triggerEvent: "scope_lock_acquired", projectId: spec.projectId, workGroupId, issueNumber, subjectKey,
  });
}
