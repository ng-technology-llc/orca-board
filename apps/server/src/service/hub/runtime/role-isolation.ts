import { randomBytes } from "node:crypto";
import {
  HubAlertIdSchema, HubAlertSchema, LOCAL_MACHINE_CODE,
  type HubAlert, type MachineAccountKind, type MachineCode,
  type ProjectId, type RoleIsolationMode, type WorkGroupId,
} from "@orca-board/contract";
import type { ServerConfig } from "../../../adapters/config.ts";
import type { StoragePort } from "../../../adapters/sqlite-store.ts";
import type { MachineRuntimeInfo } from "../../board-machine-registry.ts";
import type { BoardService } from "../../board-service.ts";
import type { IsolationCheckerPort, RoleRuntimeError } from "./role-runtime-types.ts";

export interface ResolvedRoleTargetMachine {
  readonly machineCode: MachineCode;
  readonly hcMachineName: string | null;
  readonly accountKind: MachineAccountKind;
  readonly isolationMode: RoleIsolationMode;
}

const AI_ACCOUNT_HINT_PATTERN = /(?:^|[-_.@])orca[-_]?ai(?:$|[-_.])/iu;

function defaultClassifyMachineKind(
  machine: { readonly machineCode: MachineCode; readonly hcMachineName: string | null; readonly host: string | null },
  configuredAiMachine: string | undefined,
): MachineAccountKind {
  if (machine.machineCode === LOCAL_MACHINE_CODE) return "owner_account";
  if (configuredAiMachine !== undefined && configuredAiMachine.trim().length > 0) {
    const trimmed = configuredAiMachine.trim();
    if (machine.machineCode === trimmed || machine.hcMachineName === trimmed) return "ai_account";
  }
  if (machine.hcMachineName !== null && AI_ACCOUNT_HINT_PATTERN.test(machine.hcMachineName)) return "ai_account";
  if (machine.host !== null && AI_ACCOUNT_HINT_PATTERN.test(machine.host)) return "ai_account";
  return "owner_account";
}

function classifyMachine(
  info: MachineRuntimeInfo | null,
  machineCode: MachineCode,
  configuredAiMachine: string | undefined,
  checker: IsolationCheckerPort | undefined,
): MachineAccountKind {
  const params = { machineCode, hcMachineName: info?.hcMachineName ?? null, host: info?.host ?? null };
  return checker?.classifyMachineAccountKind !== undefined
    ? checker.classifyMachineAccountKind(params)
    : defaultClassifyMachineKind(params, configuredAiMachine);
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

function pickCandidateMachine(params: {
  readonly requestedMachineCode: MachineCode | undefined;
  readonly machines: readonly MachineRuntimeInfo[];
  readonly configuredAiMachine: string | undefined;
  readonly checker: IsolationCheckerPort | undefined;
}):
  | { readonly ok: true; readonly machineCode: MachineCode; readonly info: MachineRuntimeInfo | null; readonly accountKind: MachineAccountKind }
  | RoleRuntimeError {
  if (params.requestedMachineCode !== undefined) {
    if (params.requestedMachineCode === LOCAL_MACHINE_CODE) {
      return { ok: true, machineCode: LOCAL_MACHINE_CODE, info: null, accountKind: "owner_account" };
    }
    const found = params.machines.find((m) => m.machineCode === params.requestedMachineCode);
    if (found === undefined || found.state !== "connected") {
      return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: params.requestedMachineCode };
    }
    return {
      ok: true, machineCode: found.machineCode, info: found,
      accountKind: classifyMachine(found, found.machineCode, params.configuredAiMachine, params.checker),
    };
  }
  for (const machine of params.machines) {
    if (machine.state !== "connected") continue;
    const kind = classifyMachine(machine, machine.machineCode, params.configuredAiMachine, params.checker);
    if (kind === "ai_account") {
      return { ok: true, machineCode: machine.machineCode, info: machine, accountKind: "ai_account" };
    }
  }
  return { ok: true, machineCode: LOCAL_MACHINE_CODE, info: null, accountKind: "owner_account" };
}

interface IsolationEvalContext {
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly store: StoragePort;
  readonly isolationChecker: IsolationCheckerPort | undefined;
  readonly nowIso: string;
}

async function verifyAiAccountTarget(
  ctx: IsolationEvalContext,
  machineCode: MachineCode,
  info: MachineRuntimeInfo,
): Promise<{ readonly ok: true; readonly target: ResolvedRoleTargetMachine } | RoleRuntimeError> {
  const check =
    ctx.isolationChecker !== undefined
      ? await ctx.isolationChecker.checkAiAccountMachine({ machineCode, hcMachineName: info.hcMachineName })
      : { ok: true };
  if (!check.ok) {
    ctx.store.hub.saveHubAlert(
      createUnisolatedAlert({ ...ctx, machineCode, reason: "isolation_check_failed" }),
    );
    return {
      ok: false, code: "ISOLATION_CHECK_FAILED", machineCode,
      checkName: check.failedCheckName ?? "ai_account_isolation",
    };
  }
  return {
    ok: true,
    target: {
      machineCode, hcMachineName: info.hcMachineName,
      accountKind: "ai_account", isolationMode: "ai_account",
    },
  };
}

function resolveOwnerAccountFallback(
  ctx: IsolationEvalContext,
  machineCode: MachineCode,
  info: MachineRuntimeInfo | null,
  allowUnisolatedFallback: boolean,
): { readonly ok: true; readonly target: ResolvedRoleTargetMachine } | RoleRuntimeError {
  if (!allowUnisolatedFallback) {
    return { ok: false, code: "OWNER_ACCOUNT_DEGRADED_REQUIRED", machineCode };
  }
  ctx.store.hub.saveHubAlert(
    createUnisolatedAlert({ ...ctx, machineCode, reason: "no_admin_privilege" }),
  );
  return {
    ok: true,
    target: {
      machineCode, hcMachineName: info?.hcMachineName ?? null,
      accountKind: "owner_account", isolationMode: "owner_account_degraded",
    },
  };
}

export function resolveAndCheckRoleIsolation(params: {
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
}): Promise<{ readonly ok: true; readonly target: ResolvedRoleTargetMachine } | RoleRuntimeError> {
  const picked = pickCandidateMachine({
    requestedMachineCode: params.requestedMachineCode,
    machines: params.boardService.listMachineStates(),
    configuredAiMachine: params.config.isolation.ai_account_machine,
    checker: params.isolationChecker,
  });
  if (!picked.ok) return Promise.resolve(picked);
  if (picked.accountKind === "ai_account" && picked.info !== null) {
    return verifyAiAccountTarget(params, picked.machineCode, picked.info);
  }
  return Promise.resolve(
    resolveOwnerAccountFallback(params, picked.machineCode, picked.info, params.allowUnisolatedFallback),
  );
}
