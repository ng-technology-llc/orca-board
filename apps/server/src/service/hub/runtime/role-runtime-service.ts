import {
  LOCAL_MACHINE_CODE, canIdentityAccessWorkGroupResource,
  type AgentId, type Identity, type ListQuotaInput, type ListQuotaOutput,
  type ListRolesInput, type ListRolesOutput, type ProviderQuotaPool, type QuotaProvider,
  type RoleInstance, type RoleInstanceId, type SpawnRoleInput, type StopRoleInput,
} from "@orca-board/contract";
import { createAccountPoolQuotaAdapter, type AccountPoolQuotaPort } from "../../../adapters/account-pool-quota.ts";
import { buildRoleHandoffSummary, inspectRoleTranscriptText } from "../../../adapters/role-transcript-inspector.ts";
import type { StoredRoleInstanceRecord } from "../../../adapters/sqlite-role-runtime.ts";
import type { HubAgentRuntimeSnapshot, HubCoalescedWakeBatch, HubWakeDispatchResult } from "../hub-types.ts";
import { resolveConnectedAiAccountMachine } from "./role-isolation.ts";
import { RoleLifecycleCoordinator } from "./role-lifecycle-coordinator.ts";
import type {
  CreateHubRoleRuntimeOptions, HubRoleRuntimeService, QuotaFailoverOutcome,
  SpawnRoleExtraContext, SpawnRoleResult, StopRoleResult, VerifyRoleModelOutcome,
} from "./role-runtime-types.ts";
import { executeSpawnRole } from "./role-spawn-executor.ts";
import { cleanupStagedRoleDir } from "./role-staging.ts";
import {
  detectRoleQuotaExhausted, readTranscriptForRecord, resolveRestartMachineCode,
  runRoleQuotaExhaustedFailover, runVerifyRoleModelAfterFirstTurn, type VerificationFailoverDeps,
} from "./role-verification-failover.ts";

function formatWakeMessageText(batch: HubCoalescedWakeBatch): string {
  return `[wake:${batch.wakeId}] role=${batch.targetRole} events=${batch.triggerEvents.join(",")} templates=${batch.promptTemplateKeys.join(",")}`;
}

class HubRoleRuntimeServiceImpl implements HubRoleRuntimeService {
  private readonly options: CreateHubRoleRuntimeOptions;
  private readonly quotaAdapter: AccountPoolQuotaPort;
  private readonly now: () => Date;
  private readonly inFlightReservations = new Map<string, number>();
  private readonly lifecycle: RoleLifecycleCoordinator;
  private readonly unsubscribeLifecycle: () => void;

  constructor(options: CreateHubRoleRuntimeOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.quotaAdapter =
      options.quotaAdapter ??
      createAccountPoolQuotaAdapter({ herdrClient: options.herdrClient, now: this.now });
    this.lifecycle = new RoleLifecycleCoordinator({
      options,
      now: this.now,
      verifyRoleModelAfterFirstTurn: (id) => this.verifyRoleModelAfterFirstTurn(id),
      detectRoleQuotaExhaustedSignal: (id) => this.detectRoleQuotaExhaustedSignal(id),
      handleRoleQuotaExhausted: (id) => this.handleRoleQuotaExhausted(id),
    });
    this.unsubscribeLifecycle = options.boardService.onAgentLifecycleChange((ev) => {
      this.lifecycle.handleEvent(ev);
    });
  }

  private getFailoverDeps(): VerificationFailoverDeps {
    return {
      store: this.options.store,
      transcriptSource: this.options.transcriptSource,
      homeDir: this.options.homeDir,
      now: this.now,
      stopRole: (input) => this.stopRole(input),
      spawnRole: (input, extra) => this.spawnRole(input, extra),
      resolveMachineName: (code) =>
        code === LOCAL_MACHINE_CODE
          ? null
          : (this.options.boardService.listMachineStates().find((m) => m.machineCode === code)?.hcMachineName ?? null),
    };
  }

  spawnRole(input: SpawnRoleInput, extra?: SpawnRoleExtraContext): Promise<SpawnRoleResult> {
    return executeSpawnRole({
      options: this.options, quotaAdapter: this.quotaAdapter,
      inFlightReservations: this.inFlightReservations, now: this.now, input, extra,
    });
  }

  async stopRole(input: StopRoleInput): Promise<StopRoleResult> {
    const rec = this.options.store.roleRuntime.getRoleInstance(input.roleInstanceId);
    if (rec === null) {
      return { ok: false, code: "ROLE_INSTANCE_NOT_FOUND", roleInstanceId: input.roleInstanceId };
    }
    const r = rec.roleInstance;
    const wasActive = r.lifecycleState === "starting" || r.lifecycleState === "running";
    const runtimeTarget = this.options.boardService.getAgentRuntime(r.agentId);
    if (
      runtimeTarget !== null && runtimeTarget.terminal !== null &&
      runtimeTarget.terminal.state === "live" && this.options.herdrClient.interruptTerminal !== undefined
    ) {
      await this.options.herdrClient
        .interruptTerminal({ terminal: runtimeTarget.terminal.address, timeoutSeconds: 5 })
        .catch((err: unknown) => {
          this.options.logger.warn("role_stop_interrupt_failed", { roleInstanceId: r.roleInstanceId, error: err });
        });
    }
    this.options.authService.revokeCredentialsForAgent(r.agentId);
    const nowIso = this.now().toISOString();
    this.options.store.roleRuntime.updateRoleLifecycle({
      roleInstanceId: r.roleInstanceId, lifecycleState: "stopped", stoppedAt: nowIso, updatedAt: nowIso,
    });
    const timeoutSec = this.options.loadLiveConfig().herdr.remote_exec_timeout_seconds;
    await cleanupStagedRoleDir({
      location: rec.stagedLocation, machineName: rec.stagedMachineName, dirPath: rec.stagedDirPath,
      herdrClient: this.options.herdrClient, timeoutSeconds: timeoutSec,
    }).catch((err: unknown) => {
      this.options.logger.debug("role_stop_cleanup_failed", { roleInstanceId: r.roleInstanceId, error: err });
    });
    this.options.logger.operation("role_stopped", { roleInstanceId: r.roleInstanceId, reason: input.reason });
    return {
      ok: true,
      output: {
        roleInstanceId: r.roleInstanceId, lifecycleState: "stopped",
        releasedSlot: wasActive, credentialRevoked: true, stoppedAt: nowIso,
      },
    };
  }

  listRoles(identity: Identity, filter: ListRolesInput): ListRolesOutput {
    const records = this.options.store.roleRuntime.listRoleInstances(filter.includeStopped === true);
    const roles: RoleInstance[] = [];
    for (const rec of records) {
      const r = rec.roleInstance;
      if (filter.projectId !== undefined && r.projectId !== filter.projectId) continue;
      if (filter.workGroupId !== undefined && r.workGroupId !== filter.workGroupId) continue;
      if (filter.role !== undefined && r.role !== filter.role) continue;
      if (canIdentityAccessWorkGroupResource(identity, { projectId: r.projectId, workGroupId: r.workGroupId, issueNumber: r.issueNumber }, "bound_work_group")) {
        roles.push(r);
      }
    }
    return { serverTime: this.now().toISOString(), roles };
  }

  async listQuota(input: ListQuotaInput): Promise<ListQuotaOutput> {
    const config = this.options.loadLiveConfig();
    const providersToQuery: readonly QuotaProvider[] =
      input.provider !== undefined ? [input.provider] : ["claude_code", "agy", "codex"];
    const aiMachine = resolveConnectedAiAccountMachine({
      machines: this.options.boardService.listMachineStates(),
      configuredAiMachine: config.isolation.ai_account_machine,
      checker: this.options.isolationChecker,
    });
    const target = {
      machineName: aiMachine?.hcMachineName ?? null,
      ...(aiMachine !== null ? { machineCode: aiMachine.machineCode } : {}),
    };
    const pools: ProviderQuotaPool[] = [];
    for (const provider of providersToQuery) {
      const section = provider === "claude_code" ? config.providers.claude_code : provider === "agy" ? config.providers.agy : config.providers.codex;
      const blacklisted = new Set(this.options.store.roleRuntime.listBlacklistedAccountSlots({ provider }));
      pools.push(
        await this.quotaAdapter.queryProviderQuota({
          provider, quotaCommand: section?.quota_command ?? null, target,
          blacklistedSlots: blacklisted, refresh: input.refresh === true,
        }),
      );
    }
    return { serverTime: this.now().toISOString(), providers: pools };
  }

  verifyRoleModelAfterFirstTurn(roleInstanceId: RoleInstanceId): Promise<VerifyRoleModelOutcome> {
    return runVerifyRoleModelAfterFirstTurn(this.getFailoverDeps(), roleInstanceId);
  }

  handleRoleQuotaExhausted(
    roleInstanceId: RoleInstanceId,
    context?: { readonly planSummary?: string | null; readonly progressNote?: string | null; readonly reason?: "quota_failover" | "stuck_restart" },
  ): Promise<QuotaFailoverOutcome> {
    return runRoleQuotaExhaustedFailover(this.getFailoverDeps(), roleInstanceId, context);
  }

  detectRoleQuotaExhaustedSignal(roleInstanceId: RoleInstanceId): Promise<boolean> {
    return detectRoleQuotaExhausted(this.getFailoverDeps(), roleInstanceId);
  }

  async dispatchWake(batch: HubCoalescedWakeBatch): Promise<HubWakeDispatchResult> {
    const address = this.options.boardService.getAgentRuntime(batch.targetAgentId)?.terminal?.address ?? batch.terminalId;
    if (address === null) return { delivered: false, reason: "missing_terminal" };
    await this.options.herdrDispatch.sendToTerminal({ terminal: address, text: formatWakeMessageText(batch) });
    return { delivered: true };
  }

  async confirmWakeRead(params: { readonly agentId: AgentId; readonly wakeId: string }): Promise<boolean> {
    const rec = this.options.store.roleRuntime.getRoleInstanceByAgentId(params.agentId);
    if (rec === null || this.options.transcriptSource === undefined) return false;
    const raw = await this.options.transcriptSource.readTranscriptText({
      agentId: params.agentId, provider: rec.roleInstance.provider,
      machineCode: rec.roleInstance.machineCode, hcMachineName: rec.stagedMachineName, window: "tail",
    });
    return raw !== null && inspectRoleTranscriptText(rec.roleInstance.provider, raw).seenWakeIds.includes(params.wakeId);
  }

  async stopRoleForBreaker(params: { readonly roleSlotKey: string; readonly agentId: AgentId }): Promise<void> {
    const rec = this.options.store.roleRuntime.getRoleInstanceByAgentId(params.agentId);
    if (rec === null) { this.options.authService.revokeCredentialsForAgent(params.agentId); return; }
    await this.stopRole({ roleInstanceId: rec.roleInstance.roleInstanceId, reason: "circuit_breaker" });
  }

  async respawnLostRole(params: {
    readonly roleSlotKey: string;
    readonly projectId: SpawnRoleInput["projectId"];
    readonly workGroupId: SpawnRoleInput["workGroupId"];
    readonly issueNumber: SpawnRoleInput["issueNumber"];
    readonly role: SpawnRoleInput["role"];
  }): Promise<{ readonly agentId: AgentId; readonly terminalId: RoleInstance["terminalId"]; readonly initialTurn?: number } | null> {
    const prev = this.options.store.roleRuntime
      .listRoleInstances(true)
      .find((rec: StoredRoleInstanceRecord) => rec.roleSlotKey === params.roleSlotKey);
    const restartMachine = prev !== undefined ? resolveRestartMachineCode(prev) : undefined;
    const prevTranscript = prev !== undefined ? await readTranscriptForRecord(this.getFailoverDeps(), prev, "tail") : null;
    const handoffSummary =
      prev !== undefined
        ? buildRoleHandoffSummary({
            role: params.role, reason: "stuck_restart", issueNumber: params.issueNumber,
            previousProvider: prev.roleInstance.provider, previousTranscriptText: prevTranscript,
            ...(this.options.homeDir !== undefined ? { homeDir: this.options.homeDir } : {}),
          })
        : undefined;
    const res = await this.spawnRole(
      {
        projectId: params.projectId, role: params.role, workGroupId: params.workGroupId, issueNumber: params.issueNumber,
        ...(restartMachine !== undefined ? { machineCode: restartMachine } : {}),
        allowUnisolatedFallback: prev?.roleInstance.isolationMode === "owner_account_degraded",
        handoffReason: "stuck_restart",
      },
      handoffSummary !== undefined ? { handoffSummary } : undefined,
    );
    if (!res.ok) return null;
    return { agentId: res.output.roleInstance.agentId, terminalId: res.output.roleInstance.terminalId, initialTurn: 0 };
  }

  getAgentRuntimeSnapshot(agentId: AgentId): HubAgentRuntimeSnapshot | null {
    const target = this.options.boardService.getAgentRuntime(agentId);
    if (target === null) return null;
    return {
      agentId, terminalId: target.summary.terminalId, status: target.summary.status,
      busy: target.summary.status === "working", turn: target.summary.turnSeq,
      statusChangedAtMs: Date.parse(target.summary.statusSince),
    };
  }

  close(): void {
    this.lifecycle.close();
    this.unsubscribeLifecycle();
  }
}

export function createHubRoleRuntime(options: CreateHubRoleRuntimeOptions): HubRoleRuntimeService {
  return new HubRoleRuntimeServiceImpl(options);
}
