import type { RoleHandoffReason, SpawnRoleInput } from "@orca-board/contract";
import { buildRoleHandoffSummary } from "../../../../adapters/role-transcript-inspector.ts";
import type { StoredRoleInstanceRecord } from "../../../../adapters/sqlite-role-runtime.ts";
import type { HubRespawnRoleParams, HubRespawnRoleResult } from "../../hub-types.ts";
import type {
  CreateHubRoleRuntimeOptions,
  RoleRuntimeError,
  SpawnRoleExtraContext,
  SpawnRoleResult,
} from "../role-runtime-types.ts";
import {
  readTranscriptForRecord,
  resolveRestartMachineCode,
  type VerificationFailoverDeps,
} from "../role-verification-failover.ts";

function isSimulatedKillError(err: unknown): boolean {
  return err instanceof Error && err.name === "SimulatedProcessKillError";
}

function classifySpawnRuntimeError(err: RoleRuntimeError): HubRespawnRoleResult {
  switch (err.code) {
    case "ROLE_CONCURRENCY_LIMIT_REACHED":
      return { kind: "deferred_concurrency", reason: err.code };
    case "MACHINE_UNREACHABLE":
    case "QUOTA_POOL_EXHAUSTED":
      return { kind: "transient_error", reason: err.code };
    case "PROVIDER_CAPABILITY_MISSING":
    case "CROSS_PROVIDER_REQUIRED":
    case "ISOLATION_CHECK_FAILED":
    case "OWNER_ACCOUNT_DEGRADED_REQUIRED":
    case "PROJECT_DIRECTORY_NOT_FOUND":
    case "WORK_GROUP_NOT_FOUND":
    case "ROLE_INSTANCE_NOT_FOUND":
      return { kind: "permanent_failure", code: err.code, reason: err.code };
  }
}

function resolveHandoffReason(
  spawnReason: HubRespawnRoleParams["spawnReason"],
): RoleHandoffReason | undefined {
  if (spawnReason === "quota_failover") return "quota_failover";
  if (spawnReason === "stuck_restart" || spawnReason === undefined) return "stuck_restart";
  return undefined;
}

/**
 * Spawns a hub-managed role slot with explicit outcome classification,
 * slot-level `allowUnisolatedFallback`, `orca.role_slot_key` tagging, and
 * `fresh_generation` handoff suppression (ADR 0023 §1, #259 2①/2③/2⑤).
 */
export async function executeClassifiedRespawnRole(params: {
  readonly options: CreateHubRoleRuntimeOptions;
  readonly failoverDeps: VerificationFailoverDeps;
  readonly spawnRole: (input: SpawnRoleInput, extra?: SpawnRoleExtraContext) => Promise<SpawnRoleResult>;
  readonly request: HubRespawnRoleParams;
}): Promise<HubRespawnRoleResult> {
  const { options, failoverDeps, spawnRole, request } = params;
  const prev = options.store.roleRuntime
    .listRoleInstances(true)
    .find((rec: StoredRoleInstanceRecord) => rec.roleSlotKey === request.roleSlotKey);
  const restartMachine = prev !== undefined ? resolveRestartMachineCode(prev) : undefined;
  const handoffReason = resolveHandoffReason(request.spawnReason);

  let handoffSummary: string | undefined;
  if (handoffReason !== undefined && prev !== undefined) {
    const prevTranscript = await readTranscriptForRecord(failoverDeps, prev, "tail");
    handoffSummary = buildRoleHandoffSummary({
      role: request.role,
      reason: handoffReason,
      issueNumber: request.issueNumber,
      previousProvider: prev.roleInstance.provider,
      previousTranscriptText: prevTranscript,
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    });
  }

  const allowUnisolatedFallback =
    request.allowUnisolatedFallback ??
    (prev?.roleInstance.isolationMode === "owner_account_degraded");

  try {
    const res = await spawnRole(
      {
        projectId: request.projectId,
        role: request.role,
        workGroupId: request.workGroupId,
        issueNumber: request.issueNumber,
        ...(restartMachine !== undefined ? { machineCode: restartMachine } : {}),
        allowUnisolatedFallback,
        ...(handoffReason !== undefined ? { handoffReason } : {}),
      },
      {
        roleSlotKey: request.roleSlotKey,
        ...(handoffSummary !== undefined ? { handoffSummary } : {}),
      },
    );
    if (!res.ok) return classifySpawnRuntimeError(res);
    return {
      kind: "spawned",
      agentId: res.output.roleInstance.agentId,
      terminalId: res.output.roleInstance.terminalId,
      initialTurn: 0,
      roleInstanceId: res.output.roleInstance.roleInstanceId,
    };
  } catch (err: unknown) {
    if (isSimulatedKillError(err)) throw err;
    return {
      kind: "transient_error",
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}
