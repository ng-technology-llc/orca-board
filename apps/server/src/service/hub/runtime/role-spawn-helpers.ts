import { resolve } from "node:path";
import type {
  AgentId,
  QuotaProvider,
  RoleInstanceId,
  SpawnRoleInput,
} from "@orca-board/contract";
import {
  selectBestAccountSlot,
  type AccountPoolQuotaPort,
} from "../../../adapters/account-pool-quota.ts";
import type { ResolvedRoleTargetMachine } from "./role-isolation.ts";
import type {
  CreateHubRoleRuntimeOptions,
  RoleRuntimeError,
  SpawnRoleExtraContext,
} from "./role-runtime-types.ts";
import { cleanupStagedRoleDir, type StagedRoleAssets } from "./role-staging.ts";
import { buildFallbackScopeKey, saveQuotaExhaustedAlert } from "./role-verification-failover.ts";

function commandHasSlotPlaceholder(launchCommand: readonly string[]): boolean {
  return launchCommand.some((arg) => arg.includes("{slot}"));
}

function isPathInsideDir(candidatePath: string, baseDir: string): boolean {
  const normCandidate = resolve(candidatePath).replace(/\/+$/u, "");
  const normBase = resolve(baseDir).replace(/\/+$/u, "");
  return normCandidate === normBase || normCandidate.startsWith(`${normBase}/`);
}

export function resolveAndValidateRoleCwd(params: {
  readonly options: CreateHubRoleRuntimeOptions;
  readonly input: SpawnRoleInput;
  readonly extra: SpawnRoleExtraContext | undefined;
  readonly target: ResolvedRoleTargetMachine;
}): { readonly ok: true; readonly cwd: string } | RoleRuntimeError {
  const explicitCwd = params.extra?.cwd?.trim();
  const resolved =
    explicitCwd !== undefined && explicitCwd.length > 0
      ? explicitCwd
      : params.options.resolveProjectCwd?.(params.input.projectId, params.target.machineCode)?.trim() ?? "";
  if (resolved.length === 0) {
    return {
      ok: false,
      code: "PROJECT_DIRECTORY_NOT_FOUND",
      projectId: params.input.projectId,
      machineCode: params.target.machineCode,
    };
  }
  if (
    params.target.accountKind === "ai_account" &&
    params.options.homeDir !== undefined &&
    params.options.homeDir.trim().length > 0 &&
    isPathInsideDir(resolved, params.options.homeDir)
  ) {
    return {
      ok: false,
      code: "ISOLATION_CHECK_FAILED",
      machineCode: params.target.machineCode,
      checkName: "ai_account_isolation",
    };
  }
  return { ok: true, cwd: resolved };
}

export async function pickQuotaSlot(params: {
  readonly options: CreateHubRoleRuntimeOptions;
  readonly quotaAdapter: AccountPoolQuotaPort;
  readonly now: () => Date;
  readonly provider: QuotaProvider;
  readonly model: string;
  readonly launchCommand: readonly string[];
  readonly quotaCommand: readonly string[] | null;
  readonly target: ResolvedRoleTargetMachine;
  readonly input: SpawnRoleInput;
  readonly extra: SpawnRoleExtraContext | undefined;
  readonly nowIso: string;
}): Promise<{ readonly ok: true; readonly accountSlot: number | null } | RoleRuntimeError> {
  const isSwitch = params.extra?.requireAccountSwitch === true;
  const hasSlotTemplate = commandHasSlotPlaceholder(params.launchCommand);
  if (params.quotaCommand === null) {
    return isSwitch
      ? { ok: false, code: "QUOTA_POOL_EXHAUSTED", provider: params.provider }
      : { ok: true, accountSlot: null };
  }
  if (isSwitch && !hasSlotTemplate) {
    return { ok: false, code: "QUOTA_POOL_EXHAUSTED", provider: params.provider };
  }
  const scopeKey = buildFallbackScopeKey(params.input.projectId, params.input.workGroupId);
  const blacklisted = new Set(
    params.options.store.roleRuntime.listBlacklistedAccountSlots({ provider: params.provider, scopeKey }),
  );
  const pool = await params.quotaAdapter.queryProviderQuota({
    provider: params.provider,
    quotaCommand: params.quotaCommand,
    target: { machineName: params.target.hcMachineName, machineCode: params.target.machineCode },
    blacklistedSlots: blacklisted,
    refresh: params.extra?.refreshQuota === true,
  });
  if (pool.probeError !== null && pool.accounts.length === 0) {
    if (isSwitch || hasSlotTemplate) {
      return { ok: false, code: "QUOTA_POOL_EXHAUSTED", provider: params.provider };
    }
    return { ok: true, accountSlot: null };
  }
  const picked = selectBestAccountSlot({
    pool, model: params.model, blacklistedSlots: blacklisted,
    ...(params.extra?.excludedSlots !== undefined ? { excludedSlots: params.extra.excludedSlots } : {}),
    nowMs: params.now().getTime(),
  });
  if (picked !== null) return { ok: true, accountSlot: picked };
  if (!isSwitch) {
    saveQuotaExhaustedAlert({
      store: params.options.store, projectId: params.input.projectId, workGroupId: params.input.workGroupId,
      issueNumber: params.input.issueNumber, agentId: null, provider: params.provider, nowIso: params.nowIso,
    });
  }
  return { ok: false, code: "QUOTA_POOL_EXHAUSTED", provider: params.provider };
}

export async function rollbackFailedLaunch(params: {
  readonly options: CreateHubRoleRuntimeOptions;
  readonly staged: StagedRoleAssets | null;
  readonly launchedTerminalAddress: string | null;
  readonly registeredAgentId: AgentId | null;
  readonly persistedRoleInstanceId: RoleInstanceId | null;
  readonly nowIso: string;
  readonly timeoutSeconds: number;
}): Promise<void> {
  if (params.launchedTerminalAddress !== null && params.options.herdrClient.interruptTerminal !== undefined) {
    await params.options.herdrClient
      .interruptTerminal({ terminal: params.launchedTerminalAddress, timeoutSeconds: 5 })
      .catch((interruptErr: unknown) => {
        params.options.logger.warn("role_spawn_rollback_interrupt_failed", { error: interruptErr });
      });
  }
  if (params.registeredAgentId !== null) {
    params.options.authService.revokeCredentialsForAgent(params.registeredAgentId);
  }
  if (params.persistedRoleInstanceId !== null) {
    params.options.store.roleRuntime.updateRoleLifecycle({
      roleInstanceId: params.persistedRoleInstanceId,
      lifecycleState: "failed",
      stoppedAt: params.nowIso,
      updatedAt: params.nowIso,
    });
  }
  if (params.staged !== null) {
    await cleanupStagedRoleDir({
      location: params.staged.location,
      machineName: params.staged.machineName,
      dirPath: params.staged.dirPath,
      herdrClient: params.options.herdrClient,
      timeoutSeconds: params.timeoutSeconds,
    }).catch((cleanupErr: unknown) => {
      params.options.logger.debug("role_staged_dir_rollback_failed", { error: cleanupErr });
    });
  }
}
