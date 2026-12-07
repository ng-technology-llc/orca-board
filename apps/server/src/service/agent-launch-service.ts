import {
  CONTRACT_VERSION,
  LOCAL_MACHINE_CODE,
  type AgentId,
  type LaunchAgentInput,
  type LaunchAgentOutput,
  type MachineCode,
} from "@orca-board/contract";
import type { HerdrClientPort } from "../adapters/herdr-types.ts";
import {
  cleanupHookAssets,
  stageHookAssetsLocal,
  stageHookAssetsRemote,
  type StagedHookAssets,
} from "../adapters/hook-assets.ts";
import type { ServerLogger } from "../adapters/logger.ts";
import type { AuthService } from "./auth-service.ts";
import { buildScopedIds, parseHerdrAddress } from "./board-helpers.ts";
import type { BoardService } from "./board-service.ts";

export interface AgentLaunchServiceOptions {
  readonly authService: AuthService;
  readonly boardService: BoardService;
  readonly herdrClient: HerdrClientPort;
  readonly logger: ServerLogger;
  readonly getLocalApiBaseUrl: () => string;
  readonly remoteExecTimeoutSeconds: number;
  readonly hookCredentialTtlSeconds?: number;
  readonly claudeBin?: string;
  readonly agyBin?: string;
}

export type AgentLaunchError =
  | { readonly ok: false; readonly code: "LAUNCH_PROVIDER_UNSUPPORTED"; readonly provider: string }
  | { readonly ok: false; readonly code: "MACHINE_NOT_FOUND"; readonly machine: string }
  | { readonly ok: false; readonly code: "MACHINE_UNREACHABLE"; readonly machineCode: MachineCode }
  | { readonly ok: false; readonly code: "AGENT_LAUNCH_FAILED"; readonly reason: string };

type LaunchAgentResult =
  | { readonly ok: true; readonly output: LaunchAgentOutput }
  | AgentLaunchError;

export interface AgentLaunchService {
  launchAgent(input: LaunchAgentInput): Promise<LaunchAgentResult>;
  close(): void;
}

const DEFAULT_HOOK_CREDENTIAL_TTL_SECONDS = 7 * 24 * 3600;

interface ResolvedTargetMachine {
  readonly machineCode: MachineCode;
  readonly hcMachineName: string | null;
}

function buildProviderArgv(params: {
  readonly provider: LaunchAgentInput["provider"];
  readonly claudeBin: string;
  readonly agyBin: string;
  readonly extraArgs: readonly string[];
  readonly settingsFilePath: string | null;
}): readonly string[] {
  if (params.provider === "agy") {
    return [params.agyBin, ...params.extraArgs];
  }
  const hookFlags =
    params.settingsFilePath !== null
      ? ["--settings", params.settingsFilePath]
      : [];
  return [params.claudeBin, ...hookFlags, ...params.extraArgs];
}

class AgentLaunchServiceImpl implements AgentLaunchService {
  private readonly options: AgentLaunchServiceOptions;
  private readonly stagedByAgentId = new Map<AgentId, StagedHookAssets>();
  private readonly unsubscribeLifecycle: () => void;

  constructor(options: AgentLaunchServiceOptions) {
    this.options = options;
    this.unsubscribeLifecycle = options.boardService.onAgentLifecycleChange((ev) => {
      if (ev.kind !== "removed") return;
      this.handleAgentRemoved(ev.agentId);
    });
  }

  private handleAgentRemoved(agentId: AgentId): void {
    this.options.authService.revokeCredentialsForAgent(agentId);
    const staged = this.stagedByAgentId.get(agentId);
    if (staged === undefined) return;
    this.stagedByAgentId.delete(agentId);
    void cleanupHookAssets(
      staged,
      this.options.herdrClient,
      this.options.remoteExecTimeoutSeconds,
    ).catch((err: unknown) => {
      this.options.logger.debug("hook_assets_cleanup_failed", { agentId, error: err });
    });
  }

  private resolveTargetMachine(
    machine: string | undefined,
  ):
    | { readonly ok: true; readonly target: ResolvedTargetMachine }
    | AgentLaunchError {
    if (machine === undefined || machine === LOCAL_MACHINE_CODE) {
      return { ok: true, target: { machineCode: LOCAL_MACHINE_CODE, hcMachineName: null } };
    }
    const found = this.options.boardService
      .listMachineStates()
      .find((m) => m.machineCode === machine || m.hcMachineName === machine);
    if (found === undefined) {
      return { ok: false, code: "MACHINE_NOT_FOUND", machine };
    }
    if (found.state !== "connected") {
      return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: found.machineCode };
    }
    return {
      ok: true,
      target: { machineCode: found.machineCode, hcMachineName: found.hcMachineName },
    };
  }

  private async stageClaudeAssets(params: {
    readonly target: ResolvedTargetMachine;
    readonly token: string;
    readonly backendUrl: string;
    readonly isWorkerRole: boolean;
  }): Promise<StagedHookAssets> {
    const stageParams = {
      token: params.token,
      backendUrl: params.backendUrl,
      contractVersion: CONTRACT_VERSION,
      isWorkerRole: params.isWorkerRole,
    };
    if (params.target.machineCode === LOCAL_MACHINE_CODE) {
      return stageHookAssetsLocal(stageParams);
    }
    if (params.target.hcMachineName === null) {
      throw new Error("remote_machine_name_missing");
    }
    return stageHookAssetsRemote({
      herdrClient: this.options.herdrClient,
      machineName: params.target.hcMachineName,
      machineCode: params.target.machineCode,
      timeoutSeconds: this.options.remoteExecTimeoutSeconds,
      params: stageParams,
    });
  }

  private resolveHookBackendUrl(
    target: ResolvedTargetMachine,
    input: LaunchAgentInput,
  ): { readonly ok: true; readonly url: string | null } | AgentLaunchError {
    if (input.provider !== "claude_code") return { ok: true, url: null };
    if (target.machineCode !== LOCAL_MACHINE_CODE && input.hookBackendUrl === undefined) {
      return {
        ok: false,
        code: "AGENT_LAUNCH_FAILED",
        reason: "remote_claude_launch_requires_hook_backend_url",
      };
    }
    return { ok: true, url: input.hookBackendUrl ?? this.options.getLocalApiBaseUrl() };
  }

  private async rollbackStagedAssets(staged: StagedHookAssets | null): Promise<void> {
    if (staged === null) return;
    await cleanupHookAssets(
      staged,
      this.options.herdrClient,
      this.options.remoteExecTimeoutSeconds,
    ).catch((cleanupErr: unknown) => {
      this.options.logger.debug("hook_assets_rollback_failed", { error: cleanupErr });
    });
  }

  private bindHookCredentialIfNeeded(params: {
    readonly agentId: AgentId;
    readonly machineCode: MachineCode;
    readonly preparedToken: string | null;
    readonly staged: StagedHookAssets | null;
  }): string | null {
    if (params.preparedToken === null) return null;
    const ttl = this.options.hookCredentialTtlSeconds ?? DEFAULT_HOOK_CREDENTIAL_TTL_SECONDS;
    const issued = this.options.authService.registerPreparedCredential({
      token: params.preparedToken,
      identity: { kind: "standalone_agent", machineCode: params.machineCode, agentId: params.agentId },
      ttlSeconds: ttl,
      origin: "restricted_hook",
      boundAgentId: params.agentId,
    });
    if (params.staged !== null) this.stagedByAgentId.set(params.agentId, params.staged);
    return issued.expiresAt;
  }

  async launchAgent(input: LaunchAgentInput): Promise<LaunchAgentResult> {
    if (this.options.herdrClient.runTerminal === undefined) {
      return { ok: false, code: "AGENT_LAUNCH_FAILED", reason: "herdr_run_unavailable" };
    }
    const resolvedTarget = this.resolveTargetMachine(input.machine);
    if (!resolvedTarget.ok) return resolvedTarget;
    const urlRes = this.resolveHookBackendUrl(resolvedTarget.target, input);
    if (!urlRes.ok) return urlRes;

    const { target } = resolvedTarget;
    const preparedToken = urlRes.url !== null ? this.options.authService.generateSecretToken() : null;
    let staged: StagedHookAssets | null = null;
    try {
      if (preparedToken !== null && urlRes.url !== null) {
        staged = await this.stageClaudeAssets({ target, token: preparedToken, backendUrl: urlRes.url, isWorkerRole: input.isWorkerRole });
      }
      const terminal = await this.options.herdrClient.runTerminal({
        argv: buildProviderArgv({
          provider: input.provider, claudeBin: this.options.claudeBin ?? "claude", agyBin: this.options.agyBin ?? "agy",
          extraArgs: input.args, settingsFilePath: staged?.settingsFilePath ?? null,
        }),
        ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
        ...(target.hcMachineName !== null ? { on: target.hcMachineName } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        labels: { "orca.managed": "1", "orca.provider": input.provider, ...(input.isWorkerRole ? { "orca.role": "worker" } : {}) },
        ...(staged !== null ? { env: { ORCA_HOOK_CREDENTIAL_FILE: staged.credentialFilePath } } : {}),
        noParent: true, outliveParent: true,
      });
      const { agentId, terminalId } = buildScopedIds(target.machineCode, parseHerdrAddress(terminal.address).rawLocalId);
      const credentialExpiresAt = this.bindHookCredentialIfNeeded({ agentId, machineCode: target.machineCode, preparedToken, staged });
      this.options.logger.operation("agent_launched", { agentId, provider: input.provider, machineCode: target.machineCode, hookInstalled: staged !== null });
      return { ok: true, output: { agentId, terminalId, machineCode: target.machineCode, hcAddress: terminal.address, provider: input.provider, hookInstalled: staged !== null, credentialExpiresAt } };
    } catch (err: unknown) {
      await this.rollbackStagedAssets(staged);
      return { ok: false, code: "AGENT_LAUNCH_FAILED", reason: err instanceof Error ? err.message.slice(0, 180) : "launch_failed" };
    }
  }

  close(): void {
    this.unsubscribeLifecycle();
    for (const [agentId, staged] of [...this.stagedByAgentId.entries()]) {
      this.stagedByAgentId.delete(agentId);
      if (staged.location === "local") {
        void cleanupHookAssets(staged, this.options.herdrClient).catch((err: unknown) => {
          this.options.logger.debug("hook_assets_close_cleanup_failed", { agentId, error: err });
        });
      }
    }
  }
}

export function createAgentLaunchService(
  options: AgentLaunchServiceOptions,
): AgentLaunchService {
  return new AgentLaunchServiceImpl(options);
}
