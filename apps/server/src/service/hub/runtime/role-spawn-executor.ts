import { randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  LOCAL_MACHINE_CODE, RoleInstanceIdSchema, RoleInstanceSchema,
  type AgentId, type RoleIdentity, type RoleInstance,
  type RoleInstanceId, type SpawnRoleInput,
} from "@orca-board/contract";
import type { AccountPoolQuotaPort } from "../../../adapters/account-pool-quota.ts";
import { toContractModelName } from "../../../adapters/provider-capabilities.ts";
import { buildScopedIds, parseHerdrAddress } from "../../board-helpers.ts";
import { buildRoleSlotKey } from "../hub-wake-rules.ts";
import { resolveAndCheckRoleIsolation, type ResolvedRoleTargetMachine } from "./role-isolation.ts";
import {
  buildConcurrencyScopeKey,
  runRoleSpawnPreflight,
  type RolePreflightSuccess,
} from "./role-preflight.ts";
import type {
  CreateHubRoleRuntimeOptions, SpawnRoleExtraContext, SpawnRoleResult,
} from "./role-runtime-types.ts";
import {
  pickQuotaSlot,
  resolveAndValidateRoleCwd,
  rollbackFailedLaunch,
} from "./role-spawn-helpers.ts";
import { stageRoleAssets, type StagedRoleAssets } from "./role-staging.ts";

const DEFAULT_ROLE_CREDENTIAL_TTL_SECONDS = 24 * 3600;

function generateRoleInstanceId(): RoleInstanceId {
  return RoleInstanceIdSchema.parse(`rol:${randomBytes(8).toString("hex")}`);
}

function buildRoleIdentity(
  input: SpawnRoleInput,
  machineCode: ResolvedRoleTargetMachine["machineCode"],
  roleInstanceId: RoleInstanceId,
): RoleIdentity {
  if (input.role === "liaison") {
    return {
      kind: "role", role: "liaison", machineCode,
      projectId: input.projectId, workGroupId: null, issueNumber: null, roleInstanceId,
    };
  }
  if (input.workGroupId === null || input.issueNumber === null) {
    throw new Error("work_group_role_missing_binding");
  }
  return {
    kind: "role", role: input.role, machineCode,
    projectId: input.projectId, workGroupId: input.workGroupId, issueNumber: input.issueNumber, roleInstanceId,
  };
}

function registerSpawnCredentials(params: {
  readonly options: CreateHubRoleRuntimeOptions;
  readonly input: SpawnRoleInput;
  readonly machineCode: ResolvedRoleTargetMachine["machineCode"];
  readonly roleInstanceId: RoleInstanceId;
  readonly agentId: AgentId;
  readonly roleToken: string;
  readonly hookToken: string | null;
}): void {
  params.options.authService.registerPreparedCredential({
    token: params.roleToken,
    identity: buildRoleIdentity(params.input, params.machineCode, params.roleInstanceId),
    ttlSeconds: DEFAULT_ROLE_CREDENTIAL_TTL_SECONDS,
    origin: "restricted_role",
    boundAgentId: params.agentId,
    isWorkerRole: params.input.role === "worker",
  });
  if (params.hookToken !== null) {
    params.options.authService.registerPreparedCredential({
      token: params.hookToken,
      identity: { kind: "standalone_agent", machineCode: params.machineCode, agentId: params.agentId },
      ttlSeconds: DEFAULT_ROLE_CREDENTIAL_TTL_SECONDS,
      origin: "restricted_hook",
      boundAgentId: params.agentId,
      isWorkerRole: params.input.role === "worker",
    });
  }
}

interface RoleLaunchBaseParams {
  readonly options: CreateHubRoleRuntimeOptions;
  readonly config: ReturnType<CreateHubRoleRuntimeOptions["loadLiveConfig"]>;
  readonly input: SpawnRoleInput;
  readonly extra: SpawnRoleExtraContext | undefined;
  readonly preflight: RolePreflightSuccess;
  readonly target: ResolvedRoleTargetMachine;
  readonly accountSlot: number | null;
  readonly cwd: string;
}

function persistSpawnedRoleInstance(
  params: RoleLaunchBaseParams & {
    readonly roleInstanceId: RoleInstanceId;
    readonly agentId: AgentId;
    readonly terminalId: RoleInstance["terminalId"];
    readonly staged: StagedRoleAssets;
    readonly nowIso: string;
  },
): RoleInstance {
  const { options, config, input, extra, preflight, target, accountSlot, cwd, roleInstanceId, agentId, terminalId, staged, nowIso } = params;
  const roleSlotKey = buildRoleSlotKey({
    projectId: input.projectId, workGroupId: input.workGroupId, issueNumber: input.issueNumber, role: input.role,
  });
  const roleInstance: RoleInstance = RoleInstanceSchema.parse({
    roleInstanceId, agentId, terminalId, machineCode: target.machineCode,
    isolationMode: target.isolationMode, projectId: input.projectId, role: input.role,
    workGroupId: input.workGroupId, issueNumber: input.issueNumber,
    provider: preflight.modelConfig.provider, configuredModel: toContractModelName(preflight.modelConfig.model),
    verifiedModel: null, modelVerificationStatus: "pending", accountSlot,
    singleProviderFallback: preflight.singleProviderFallback, lifecycleState: "running",
    wakeCount: 0, maxWakeCount: config.hub.max_wakes_per_role,
    bypassTurnCount: 0, maxBypassTurnCount: config.hub.max_bypass_turns_per_role,
    startedAt: nowIso, stoppedAt: null,
  });
  options.store.roleRuntime.upsertRoleInstance({
    roleInstance, roleSlotKey, configuredModelRaw: preflight.modelConfig.model,
    configuredEffort: preflight.modelConfig.effort ?? null,
    exhaustedSlots: extra?.excludedSlots !== undefined ? [...extra.excludedSlots] : [],
    workingDir: cwd,
    stagedLocation: staged.location, stagedMachineName: staged.machineName,
    stagedDirPath: staged.dirPath, logFilePath: staged.logFilePath,
    stopFailureFilePath: staged.stopFailureFilePath, updatedAt: nowIso,
  });
  return roleInstance;
}

async function stageAndStartRoleTerminal(
  params: RoleLaunchBaseParams & {
    readonly roleInstanceId: RoleInstanceId;
    readonly roleToken: string;
    readonly hookToken: string | null;
  },
): Promise<{ readonly staged: StagedRoleAssets; readonly terminalAddress: string }> {
  const { options, config, input, extra, preflight, target, accountSlot, cwd, roleInstanceId, roleToken, hookToken } = params;
  const { modelConfig } = preflight;
  const charter = extra?.charterOverride ?? options.loadCharter?.(input.role);
  const staged = await stageRoleAssets({
    roleInstanceId, role: input.role, provider: modelConfig.provider, model: modelConfig.model,
    effort: modelConfig.effort, launchCommand: modelConfig.launchCommand, accountSlot, cwd,
    location: target.machineCode === LOCAL_MACHINE_CODE ? "local" : "remote",
    machineName: target.hcMachineName, machineCode: target.machineCode,
    localBaseDir: join(config.paths.stateDir, "roles"), backendUrl: options.getLocalApiBaseUrl(),
    roleToken, hookToken, ...(charter !== undefined ? { charter } : {}),
    herdrClient: options.herdrClient, remoteExecTimeoutSeconds: config.herdr.remote_exec_timeout_seconds,
  });
  const terminal = await options.herdrDispatch.runTerminal({
    argv: staged.argv, cwd, ...(target.hcMachineName !== null ? { on: target.hcMachineName } : {}),
    name: `${input.role}-${roleInstanceId.slice(4, 10)}`,
    labels: {
      "orca.managed": "1", "orca.provider": modelConfig.provider, "orca.role": input.role,
      "orca.role_instance_id": roleInstanceId, "orca.isolation": target.isolationMode,
      ...(extra?.roleSlotKey !== undefined ? { "orca.role_slot_key": extra.roleSlotKey } : {}),
    },
    env: staged.env, noParent: true, outliveParent: true,
  });
  return { staged, terminalAddress: terminal.address };
}

async function launchAndPersistRole(
  params: RoleLaunchBaseParams & {
    readonly releaseReservation: () => void;
    readonly nowIso: string;
  },
): Promise<SpawnRoleResult> {
  const { options, config, input, extra, preflight, target, accountSlot, cwd, releaseReservation, nowIso } = params;
  const { modelConfig } = preflight;
  const roleInstanceId = generateRoleInstanceId();
  const roleToken = options.authService.generateSecretToken();
  const hookToken = modelConfig.provider === "claude_code" ? options.authService.generateSecretToken() : null;

  let staged: StagedRoleAssets | null = null;
  let launchedTerminalAddress: string | null = null;
  let registeredAgentId: AgentId | null = null;
  let persistedRoleInstanceId: RoleInstanceId | null = null;
  try {
    const launched = await stageAndStartRoleTerminal({
      options, config, input, extra, preflight, target, accountSlot, cwd, roleInstanceId, roleToken, hookToken,
    });
    staged = launched.staged;
    launchedTerminalAddress = launched.terminalAddress;
    const { agentId, terminalId } = buildScopedIds(target.machineCode, parseHerdrAddress(launchedTerminalAddress).rawLocalId);
    registerSpawnCredentials({ options, input, machineCode: target.machineCode, roleInstanceId, agentId, roleToken, hookToken });
    registeredAgentId = agentId;
    const roleInstance = persistSpawnedRoleInstance({
      options, config, input, extra, preflight, target, accountSlot, cwd, roleInstanceId, agentId, terminalId, staged, nowIso,
    });
    options.boardService.refreshAgentIsolation?.(agentId);
    persistedRoleInstanceId = roleInstance.roleInstanceId;
    releaseReservation();
    if (extra?.handoffSummary !== undefined && extra.handoffSummary.trim().length > 0) {
      await options.herdrDispatch.sendToTerminal({ terminal: launchedTerminalAddress, text: extra.handoffSummary });
    }
    options.logger.operation("role_spawned", {
      roleInstanceId, agentId, role: input.role, provider: modelConfig.provider,
      isolationMode: target.isolationMode, accountSlot,
    });
    return {
      ok: true,
      output: { roleInstance, slotUsage: { active: preflight.activeCountBeforeSpawn + 1, limit: modelConfig.maxConcurrent } },
    };
  } catch (err: unknown) {
    if (err instanceof Error && err.name === "SimulatedProcessKillError") throw err;
    await rollbackFailedLaunch({
      options, staged, launchedTerminalAddress, registeredAgentId, persistedRoleInstanceId, nowIso,
      timeoutSeconds: config.herdr.remote_exec_timeout_seconds,
    });
    throw err;
  }
}

export async function executeSpawnRole(params: {
  readonly options: CreateHubRoleRuntimeOptions;
  readonly quotaAdapter: AccountPoolQuotaPort;
  readonly inFlightReservations: Map<string, number>;
  readonly now: () => Date;
  readonly input: SpawnRoleInput;
  readonly extra: SpawnRoleExtraContext | undefined;
}): Promise<SpawnRoleResult> {
  const config = params.options.loadLiveConfig();
  const nowIso = params.now().toISOString();
  const scopeKey = buildConcurrencyScopeKey(params.input);
  const currentReserved = params.inFlightReservations.get(scopeKey) ?? 0;
  const preflight = runRoleSpawnPreflight({
    input: params.input, config, store: params.options.store,
    reservedInFlightCount: currentReserved, nowIso,
  });
  if (!preflight.ok) return preflight;

  params.inFlightReservations.set(scopeKey, currentReserved + 1);
  let reservationHeld = true;
  const releaseReservation = (): void => {
    if (!reservationHeld) return;
    reservationHeld = false;
    const next = (params.inFlightReservations.get(scopeKey) ?? 1) - 1;
    if (next <= 0) params.inFlightReservations.delete(scopeKey);
    else params.inFlightReservations.set(scopeKey, next);
  };

  try {
    const isolation = await resolveAndCheckRoleIsolation({
      requestedMachineCode: params.input.machineCode,
      allowUnisolatedFallback: params.input.allowUnisolatedFallback === true,
      projectId: params.input.projectId, workGroupId: params.input.workGroupId, issueNumber: params.input.issueNumber,
      boardService: params.options.boardService, store: params.options.store,
      config, isolationChecker: params.options.isolationChecker, nowIso,
    });
    if (!isolation.ok) return isolation;

    const cwdCheck = resolveAndValidateRoleCwd({
      options: params.options, input: params.input, extra: params.extra, target: isolation.target,
    });
    if (!cwdCheck.ok) return cwdCheck;

    const quotaPick = await pickQuotaSlot({
      options: params.options, quotaAdapter: params.quotaAdapter, now: params.now,
      provider: preflight.modelConfig.provider, model: preflight.modelConfig.model,
      launchCommand: preflight.modelConfig.launchCommand, quotaCommand: preflight.modelConfig.quotaCommand,
      target: isolation.target, input: params.input, extra: params.extra, nowIso,
    });
    if (!quotaPick.ok) return quotaPick;

    return await launchAndPersistRole({
      options: params.options, config, input: params.input, extra: params.extra,
      preflight, target: isolation.target, accountSlot: quotaPick.accountSlot,
      cwd: cwdCheck.cwd, releaseReservation, nowIso,
    });
  } finally {
    releaseReservation();
  }
}
