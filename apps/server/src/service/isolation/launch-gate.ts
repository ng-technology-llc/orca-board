import {
  CapabilityNameSchema,
  LOCAL_MACHINE_CODE,
  MachineCodeSchema,
  type CapabilityName,
  type MachineAccountKind,
  type MachineCode,
  type RoleIsolationMode,
} from "@orca-board/contract";
import type { MachineRuntimeInfo } from "../board-machine-registry.ts";
import type {
  IsolationCheckResult,
  RegisteredMachineSummary,
  ResolveLaunchTargetError,
} from "./isolation-types.ts";
import {
  classifyMachineAccountKind,
  type MachineKindDescriptor,
} from "./machine-classifier.ts";

interface ResolvedIsolatedLaunchTarget {
  readonly machineCode: MachineCode;
  readonly hcMachineName: string | null;
  readonly info: MachineRuntimeInfo | null;
  readonly accountKind: MachineAccountKind;
  readonly isolationMode: RoleIsolationMode;
}

export type LaunchGateResult =
  | { readonly ok: true; readonly target: ResolvedIsolatedLaunchTarget }
  | ResolveLaunchTargetError;

export interface ResolveIsolatedLaunchTargetParams {
  readonly requestedMachine: string | undefined;
  readonly allowUnisolatedFallback: boolean;
  readonly machines: readonly MachineRuntimeInfo[];
  readonly registeredMachines: readonly RegisteredMachineSummary[];
  readonly configuredAiMachine: string | undefined;
  readonly classifyMachine?: (params: MachineKindDescriptor) => MachineAccountKind;
  readonly checkAiAccountMachine?: (params: {
    readonly machineCode: MachineCode;
    readonly hcMachineName: string;
  }) => Promise<IsolationCheckResult>;
  readonly defaultFailedCheckName?: CapabilityName;
  readonly mapMissingMachineCodeToUnreachable?: boolean;
}

function classify(
  params: ResolveIsolatedLaunchTargetParams,
  desc: MachineKindDescriptor,
): MachineAccountKind {
  return params.classifyMachine !== undefined
    ? params.classifyMachine(desc)
    : classifyMachineAccountKind(desc, params.configuredAiMachine);
}

export function findConnectedAiAccountMachine(params: {
  readonly machines: readonly MachineRuntimeInfo[];
  readonly configuredAiMachine: string | undefined;
  readonly classifyMachine?: (params: MachineKindDescriptor) => MachineAccountKind;
}): MachineRuntimeInfo | null {
  for (const machine of params.machines) {
    if (machine.state !== "connected") continue;
    const kind =
      params.classifyMachine !== undefined
        ? params.classifyMachine(machine)
        : classifyMachineAccountKind(machine, params.configuredAiMachine);
    if (kind === "ai_account") return machine;
  }
  return null;
}

function findOfflineRegisteredAiMachineCode(
  params: ResolveIsolatedLaunchTargetParams,
): MachineCode | null {
  for (const machine of params.machines) {
    if (machine.state === "connected") continue;
    if (classify(params, machine) === "ai_account") return machine.machineCode;
  }
  for (const stored of params.registeredMachines) {
    const kind = classify(params, {
      machineCode: stored.machineCode,
      hcMachineName: stored.lastHcName,
      host: null,
    });
    if (kind === "ai_account") return stored.machineCode;
  }
  const configured = params.configuredAiMachine?.trim();
  if (configured !== undefined && configured.length > 0) {
    const parsedCode = MachineCodeSchema.safeParse(configured);
    return parsedCode.success ? parsedCode.data : MachineCodeSchema.parse("m2");
  }
  return null;
}

async function verifyConnectedAiMachine(
  params: ResolveIsolatedLaunchTargetParams,
  aiMachine: MachineRuntimeInfo,
): Promise<LaunchGateResult> {
  const check =
    params.checkAiAccountMachine !== undefined
      ? await params.checkAiAccountMachine({
          machineCode: aiMachine.machineCode,
          hcMachineName: aiMachine.hcMachineName,
        })
      : { ok: true };
  if (!check.ok) {
    return {
      ok: false,
      code: "ISOLATION_CHECK_FAILED",
      machineCode: aiMachine.machineCode,
      checkName:
        check.failedCheckName ??
        params.defaultFailedCheckName ??
        CapabilityNameSchema.parse("ai_account_isolation"),
    };
  }
  return {
    ok: true,
    target: {
      machineCode: aiMachine.machineCode,
      hcMachineName: aiMachine.hcMachineName,
      info: aiMachine,
      accountKind: "ai_account",
      isolationMode: "ai_account",
    },
  };
}

async function enforceExistingAiAccountGate(
  params: ResolveIsolatedLaunchTargetParams,
  connectedAi: MachineRuntimeInfo | null,
  offlineAiCode: MachineCode | null,
  ownerMachineCode: MachineCode,
): Promise<ResolveLaunchTargetError> {
  if (connectedAi === null) {
    return {
      ok: false,
      code: "MACHINE_UNREACHABLE",
      machineCode: offlineAiCode ?? MachineCodeSchema.parse("m2"),
    };
  }
  const verified = await verifyConnectedAiMachine(params, connectedAi);
  if (!verified.ok) return verified;
  return {
    ok: false,
    code: "OWNER_ACCOUNT_DEGRADED_REQUIRED",
    machineCode: ownerMachineCode,
  };
}

function findRequestedMachine(
  params: ResolveIsolatedLaunchTargetParams,
  requested: string,
): { readonly ok: true; readonly machine: MachineRuntimeInfo } | ResolveLaunchTargetError {
  const found = params.machines.find(
    (m) => m.machineCode === requested || m.hcMachineName === requested,
  );
  if (found === undefined) {
    const parsedCode = MachineCodeSchema.safeParse(requested);
    if (params.mapMissingMachineCodeToUnreachable === true && parsedCode.success) {
      return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: parsedCode.data };
    }
    return { ok: false, code: "MACHINE_NOT_FOUND", machine: requested };
  }
  if (found.state !== "connected") {
    return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: found.machineCode };
  }
  return { ok: true, machine: found };
}

function resolveDegradedOwnerTarget(
  machineCode: MachineCode,
  info: MachineRuntimeInfo | null,
  allowUnisolatedFallback: boolean,
): LaunchGateResult {
  if (!allowUnisolatedFallback) {
    return { ok: false, code: "OWNER_ACCOUNT_DEGRADED_REQUIRED", machineCode };
  }
  return {
    ok: true,
    target: {
      machineCode,
      hcMachineName: info?.hcMachineName ?? null,
      info,
      accountKind: "owner_account",
      isolationMode: "owner_account_degraded",
    },
  };
}

async function resolveExplicitRequestedMachine(
  params: ResolveIsolatedLaunchTargetParams,
  requested: string,
  connectedAi: MachineRuntimeInfo | null,
  offlineAiCode: MachineCode | null,
): Promise<LaunchGateResult> {
  const aiAccountExists = connectedAi !== null || offlineAiCode !== null;
  if (requested === LOCAL_MACHINE_CODE) {
    return aiAccountExists
      ? enforceExistingAiAccountGate(params, connectedAi, offlineAiCode, LOCAL_MACHINE_CODE)
      : resolveDegradedOwnerTarget(LOCAL_MACHINE_CODE, null, params.allowUnisolatedFallback);
  }
  const found = findRequestedMachine(params, requested);
  if (!found.ok) return found;
  if (classify(params, found.machine) === "ai_account") {
    return verifyConnectedAiMachine(params, found.machine);
  }
  if (aiAccountExists) {
    return enforceExistingAiAccountGate(params, connectedAi, offlineAiCode, found.machine.machineCode);
  }
  return resolveDegradedOwnerTarget(found.machine.machineCode, found.machine, params.allowUnisolatedFallback);
}

/**
 * Single unified isolation gate shared by hub role spawns (`role-isolation.ts`)
 * and `orca run` (`isolation-service.ts`).
 *
 * Whenever an AI account is configured or registered (online or offline):
 * - Failed self-check ALWAYS returns `ISOLATION_CHECK_FAILED` (412), even with `--on m1`
 * - Offline AI account ALWAYS returns `MACHINE_UNREACHABLE` (503), even with `--on m1`
 * - Explicit downgrade to an owner account is ONLY allowed when no AI account is configured/registered.
 */
export async function resolveIsolatedLaunchTarget(
  params: ResolveIsolatedLaunchTargetParams,
): Promise<LaunchGateResult> {
  const connectedAi = findConnectedAiAccountMachine({
    machines: params.machines,
    configuredAiMachine: params.configuredAiMachine,
    ...(params.classifyMachine !== undefined ? { classifyMachine: params.classifyMachine } : {}),
  });
  const offlineAiCode =
    connectedAi === null ? findOfflineRegisteredAiMachineCode(params) : null;

  if (params.requestedMachine !== undefined) {
    return resolveExplicitRequestedMachine(params, params.requestedMachine, connectedAi, offlineAiCode);
  }
  if (connectedAi !== null) {
    return verifyConnectedAiMachine(params, connectedAi);
  }
  if (offlineAiCode !== null) {
    return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: offlineAiCode };
  }
  return resolveDegradedOwnerTarget(LOCAL_MACHINE_CODE, null, params.allowUnisolatedFallback);
}
