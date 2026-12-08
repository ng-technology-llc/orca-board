import { randomBytes } from "node:crypto";
import {
  CapabilityNameSchema,
  HubAlertIdSchema,
  HubAlertSchema,
  type HubAlert,
  type MachineAccountKind,
  type MachineCode,
  type ProjectId,
  type RoleIsolationMode,
  type WorkGroupId,
} from "@orca-board/contract";
import type { ServerConfig } from "../../../adapters/config.ts";
import type { StoragePort } from "../../../adapters/sqlite-store.ts";
import type { MachineRuntimeInfo } from "../../board-machine-registry.ts";
import type { BoardService } from "../../board-service.ts";
import {
  findConnectedAiAccountMachine,
  resolveIsolatedLaunchTarget,
} from "../../isolation/launch-gate.ts";
import type { IsolationCheckerPort, RoleRuntimeError } from "./role-runtime-types.ts";

export interface ResolvedRoleTargetMachine {
  readonly machineCode: MachineCode;
  readonly hcMachineName: string | null;
  readonly accountKind: MachineAccountKind;
  readonly isolationMode: RoleIsolationMode;
}

export function resolveConnectedAiAccountMachine(params: {
  readonly machines: readonly MachineRuntimeInfo[];
  readonly configuredAiMachine: string | undefined;
  readonly checker: IsolationCheckerPort | undefined;
}): MachineRuntimeInfo | null {
  return findConnectedAiAccountMachine({
    machines: params.machines,
    configuredAiMachine: params.configuredAiMachine,
    ...(params.checker?.classifyMachineAccountKind !== undefined
      ? {
          classifyMachine: (desc) =>
            params.checker?.classifyMachineAccountKind?.(desc) ?? "owner_account",
        }
      : {}),
  });
}

function createUnisolatedAlert(params: {
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly machineCode: MachineCode;
  readonly reason: "no_admin_privilege" | "isolation_check_failed";
  readonly nowIso: string;
}): HubAlert {
  return HubAlertSchema.parse({
    alertId: HubAlertIdSchema.parse(`alt:${randomBytes(8).toString("hex")}`),
    kind: "ai_account_unisolated",
    severity: "critical",
    projectId: params.projectId,
    workGroupId: params.workGroupId,
    issueNumber: params.issueNumber,
    agentId: null,
    createdAt: params.nowIso,
    resolvedAt: null,
    params: { machineCode: params.machineCode, reason: params.reason },
  });
}

interface RoleIsolationParams {
  readonly requestedMachineCode: MachineCode | undefined;
  readonly allowUnisolatedFallback: boolean;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly boardService: BoardService;
  readonly store: StoragePort;
  readonly config: Pick<ServerConfig, "isolation">;
  readonly isolationChecker: IsolationCheckerPort | undefined;
  readonly nowIso: string;
}

function recordAlertForReason(
  params: RoleIsolationParams,
  machineCode: MachineCode,
  reason: "no_admin_privilege" | "isolation_check_failed",
): void {
  params.store.hub.saveHubAlert(
    createUnisolatedAlert({
      projectId: params.projectId,
      workGroupId: params.workGroupId,
      issueNumber: params.issueNumber,
      machineCode,
      reason,
      nowIso: params.nowIso,
    }),
  );
}

export async function resolveAndCheckRoleIsolation(
  params: RoleIsolationParams,
): Promise<{ readonly ok: true; readonly target: ResolvedRoleTargetMachine } | RoleRuntimeError> {
  const result = await resolveIsolatedLaunchTarget({
    requestedMachine: params.requestedMachineCode,
    allowUnisolatedFallback: params.allowUnisolatedFallback,
    machines: params.boardService.listMachineStates(),
    registeredMachines: params.store.listMachines(),
    configuredAiMachine: params.config.isolation.ai_account_machine,
    ...(params.isolationChecker?.classifyMachineAccountKind !== undefined
      ? {
          classifyMachine: (desc) =>
            params.isolationChecker?.classifyMachineAccountKind?.(desc) ?? "owner_account",
        }
      : {}),
    ...(params.isolationChecker !== undefined
      ? {
          checkAiAccountMachine: (target) =>
            params.isolationChecker?.checkAiAccountMachine(target) ?? Promise.resolve({ ok: true }),
        }
      : {}),
    defaultFailedCheckName: CapabilityNameSchema.parse("ai_account_isolation"),
    mapMissingMachineCodeToUnreachable: true,
  });

  if (!result.ok) {
    if (result.code === "ISOLATION_CHECK_FAILED") {
      recordAlertForReason(params, result.machineCode, "isolation_check_failed");
      return result;
    }
    if (result.code === "MACHINE_NOT_FOUND") {
      return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: params.requestedMachineCode ?? "m2" };
    }
    return result;
  }

  if (result.target.isolationMode === "owner_account_degraded") {
    recordAlertForReason(params, result.target.machineCode, "no_admin_privilege");
  }
  return {
    ok: true,
    target: {
      machineCode: result.target.machineCode,
      hcMachineName: result.target.hcMachineName,
      accountKind: result.target.accountKind,
      isolationMode: result.target.isolationMode,
    },
  };
}
