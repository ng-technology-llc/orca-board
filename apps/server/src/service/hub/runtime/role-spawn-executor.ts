import { randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  LOCAL_MACHINE_CODE, RoleInstanceIdSchema, RoleInstanceSchema,
  type AgentId, type QuotaProvider, type RoleIdentity, type RoleInstance,
  type RoleInstanceId, type SpawnRoleInput,
} from "@orca-board/contract";
import {
  selectBestAccountSlot, type AccountPoolQuotaPort,
} from "../../../adapters/account-pool-quota.ts";
import { toContractModelName } from "../../../adapters/provider-capabilities.ts";
import { buildScopedIds, parseHerdrAddress } from "../../board-helpers.ts";
import { buildRoleSlotKey } from "../hub-wake-rules.ts";
import { resolveAndCheckRoleIsolation, type ResolvedRoleTargetMachine } from "./role-isolation.ts";
import { runRoleSpawnPreflight, type RolePreflightSuccess } from "./role-preflight.ts";
import type {
  CreateHubRoleRuntimeOptions, RoleRuntimeError, SpawnRoleExtraContext, SpawnRoleResult,
} from "./role-runtime-types.ts";
import { cleanupStagedRoleDir, stageRoleAssets, type StagedRoleAssets } from "./role-staging.ts";
import { buildFallbackScopeKey, saveQuotaExhaustedAlert } from "./role-verification-failover.ts";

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

async function pickQuotaSlot(params: {
  readonly options: CreateHubRoleRuntimeOptions;
  readonly quotaAdapter: AccountPoolQuotaPort;
  readonly now: () => Date;
  readonly provider: QuotaProvider;
  readonly model: string;
  readonly quotaCommand: readonly string[] | null;
  readonly target: ResolvedRoleTargetMachine;
  readonly input: SpawnRoleInput;
  readonly excludedSlots: ReadonlySet<number> | undefined;
  readonly nowIso: string;
}): Promise<{ readonly ok: true; readonly accountSlot: number | null } | RoleRuntimeError> {
  if (params.quotaCommand === null) return { ok: true, accountSlot: null };
  const scopeKey = buildFallbackScopeKey(params.input.projectId, params.input.workGroupId);
  const blacklisted = new Set(
    params.options.store.roleRuntime.listBlacklistedAccountSlots({ provider: params.provider, scopeKey }),
  );
  const pool = await params.quotaAdapter.queryProviderQuota({
    provider: params.provider,
    quotaCommand: params.quotaCommand,
    target: { machineName: params.target.hcMachineName, machineCode: params.target.machineCode },
    blacklistedSlots: blacklisted,
  });
  if (pool.probeError !== null && pool.accounts.length === 0) return { ok: true, accountSlot: null };
  const picked = selectBestAccountSlot({
    pool, model: params.model, blacklistedSlots: blacklisted,
    ...(params.excludedSlots !== undefined ? { excludedSlots: params.excludedSlots } : {}),
    nowMs: params.now().getTime(),
  });
  if (picked !== null) return { ok: true, accountSlot: picked };
  saveQuotaExhaustedAlert({
    store: params.options.store, projectId: params.input.projectId,
    workGroupId: params.input.workGroupId, issueNumber: params.input.issueNumber,
    agentId: null, provider: params.provider, nowIso: params.nowIso,
  });
  return { ok: false, code: "QUOTA_POOL_EXHAUSTED", provider: params.provider };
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

function persistSpawnedRoleInstance(params: {
  readonly options: CreateHubRoleRuntimeOptions;
  readonly config: ReturnType<CreateHubRoleRuntimeOptions["loadLiveConfig"]>;
  readonly input: SpawnRoleInput;
  readonly preflight: RolePreflightSuccess;
  readonly target: ResolvedRoleTargetMachine;
  readonly accountSlot: number | null;
  readonly roleInstanceId: RoleInstanceId;
  readonly agentId: AgentId;
  readonly terminalId: RoleInstance["terminalId"];
  readonly staged: StagedRoleAssets;
  readonly nowIso: string;
}): RoleInstance {
  const { options, config, input, preflight, target, accountSlot, roleInstanceId, agentId, terminalId, staged, nowIso } = params;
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
    stagedLocation: staged.location, stagedMachineName: staged.machineName,
    stagedDirPath: staged.dirPath, logFilePath: staged.logFilePath,
    stopFailureFilePath: staged.stopFailureFilePath, updatedAt: nowIso,
  });
  return roleInstance;
}

async function rollbackStagedRoleAssets(
  staged: StagedRoleAssets | null,
  options: CreateHubRoleRuntimeOptions,
  timeoutSeconds: number,
): Promise<void> {
  if (staged === null) return;
  await cleanupStagedRoleDir({
    location: staged.location, machineName: staged.machineName, dirPath: staged.dirPath,
    herdrClient: options.herdrClient, timeoutSeconds,
  }).catch((cleanupErr: unknown) => {
    options.logger.debug("role_staged_dir_rollback_failed", { error: cleanupErr });
  });
}

async function launchAndPersistRole(params: {
  readonly options: CreateHubRoleRuntimeOptions;
  readonly config: ReturnType<CreateHubRoleRuntimeOptions["loadLiveConfig"]>;
  readonly input: SpawnRoleInput;
  readonly extra: SpawnRoleExtraContext | undefined;
  readonly preflight: RolePreflightSuccess;
  readonly target: ResolvedRoleTargetMachine;
  readonly accountSlot: number | null;
  readonly nowIso: string;
}): Promise<SpawnRoleResult> {
  const { options, config, input, extra, preflight, target, accountSlot, nowIso } = params;
  const { modelConfig } = preflight;
  const roleInstanceId = generateRoleInstanceId();
  const roleToken = options.authService.generateSecretToken();
  const hookToken = modelConfig.provider === "claude_code" ? options.authService.generateSecretToken() : null;
  const cwd = extra?.cwd ?? options.resolveProjectCwd?.(input.projectId, target.machineCode) ?? process.cwd();
  const charter = extra?.charterOverride ?? options.loadCharter?.(input.role);

  let staged: StagedRoleAssets | null = null;
  try {
    staged = await stageRoleAssets({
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
      },
      env: staged.env, noParent: true, outliveParent: true,
    });
    const { agentId, terminalId } = buildScopedIds(target.machineCode, parseHerdrAddress(terminal.address).rawLocalId);
    registerSpawnCredentials({ options, input, machineCode: target.machineCode, roleInstanceId, agentId, roleToken, hookToken });
    const roleInstance = persistSpawnedRoleInstance({
      options, config, input, preflight, target, accountSlot, roleInstanceId, agentId, terminalId, staged, nowIso,
    });
    if (extra?.handoffSummary !== undefined && extra.handoffSummary.trim().length > 0) {
      await options.herdrDispatch.sendToTerminal({ terminal: terminal.address, text: extra.handoffSummary });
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
    await rollbackStagedRoleAssets(staged, options, config.herdr.remote_exec_timeout_seconds);
    throw err;
  }
}

export async function executeSpawnRole(params: {
  readonly options: CreateHubRoleRuntimeOptions;
  readonly quotaAdapter: AccountPoolQuotaPort;
  readonly now: () => Date;
  readonly input: SpawnRoleInput;
  readonly extra: SpawnRoleExtraContext | undefined;
}): Promise<SpawnRoleResult> {
  const config = params.options.loadLiveConfig();
  const nowIso = params.now().toISOString();
  const preflight = runRoleSpawnPreflight({ input: params.input, config, store: params.options.store, nowIso });
  if (!preflight.ok) return preflight;

  const isolation = await resolveAndCheckRoleIsolation({
    requestedMachineCode: params.input.machineCode,
    allowUnisolatedFallback: params.input.allowUnisolatedFallback === true,
    projectId: params.input.projectId, workGroupId: params.input.workGroupId, issueNumber: params.input.issueNumber,
    boardService: params.options.boardService, store: params.options.store,
    config, isolationChecker: params.options.isolationChecker, nowIso,
  });
  if (!isolation.ok) return isolation;

  const quotaPick = await pickQuotaSlot({
    options: params.options, quotaAdapter: params.quotaAdapter, now: params.now,
    provider: preflight.modelConfig.provider, model: preflight.modelConfig.model,
    quotaCommand: preflight.modelConfig.quotaCommand, target: isolation.target,
    input: params.input, excludedSlots: params.extra?.excludedSlots, nowIso,
  });
  if (!quotaPick.ok) return quotaPick;

  return launchAndPersistRole({
    options: params.options, config, input: params.input, extra: params.extra,
    preflight, target: isolation.target, accountSlot: quotaPick.accountSlot, nowIso,
  });
}
