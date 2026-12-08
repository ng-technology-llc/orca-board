import {
  CONTRACT_VERSION,
  LOCAL_MACHINE_CODE,
  MachineCodeSchema,
  type AgentId,
  type LaunchAgentInput,
  type LaunchAgentOutput,
  type MachineCode,
  type RoleIsolationMode,
} from "@orca-board/contract";
import type { HerdrDispatchPort } from "../adapters/herdr-dispatch.ts";
import type { HerdrClientPort } from "../adapters/herdr-types.ts";
import {
  buildLaunchTerminalEnv,
  cleanupHookAssets,
  stageHookAssetsLocal,
  stageHookAssetsRemote,
  type StagedHookAssets,
} from "../adapters/hook-assets.ts";
import type { ServerLogger } from "../adapters/logger.ts";
import type { StoragePort } from "../adapters/sqlite-store.ts";
import type { AuthService } from "./auth-service.ts";
import { buildScopedIds, parseHerdrAddress } from "./board-helpers.ts";
import type { AgentLifecycleEvent, BoardService } from "./board-service.ts";
import type { IsolationService, ResolveLaunchTargetError } from "./isolation/isolation-types.ts";

export interface AgentLaunchServiceOptions {
  readonly authService: AuthService;
  readonly boardService: BoardService;
  readonly herdrClient: HerdrClientPort;
  readonly herdrDispatch: HerdrDispatchPort;
  readonly store: StoragePort;
  readonly logger: ServerLogger;
  readonly getLocalApiBaseUrl: () => string;
  readonly remoteExecTimeoutSeconds: number;
  readonly isolationService?: IsolationService;
  readonly ownerHomeDir?: string;
  readonly hookBaseDir?: string;
  readonly hookCredentialTtlSeconds?: number;
  readonly claudeBin?: string;
  readonly agyBin?: string;
  readonly now?: () => Date;
}

export type AgentLaunchError =
  | ResolveLaunchTargetError
  | { readonly ok: false; readonly code: "LAUNCH_PROVIDER_UNSUPPORTED"; readonly provider: string }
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
  readonly isolationMode: RoleIsolationMode;
  readonly canReachLocalBackend: boolean;
}

function buildProviderArgv(params: {
  readonly provider: LaunchAgentInput["provider"];
  readonly claudeBin: string;
  readonly agyBin: string;
  readonly extraArgs: readonly string[];
  readonly settingsFilePath: string | null;
}): readonly string[] {
  if (params.provider === "agy") return [params.agyBin, ...params.extraArgs];
  const hookFlags = params.settingsFilePath !== null ? ["--settings", params.settingsFilePath] : [];
  return [params.claudeBin, ...hookFlags, ...params.extraArgs];
}

function resolveLaunchCwd(
  cwd: string | undefined,
  isolationMode: RoleIsolationMode,
  ownerHomeDir: string | undefined,
): string | undefined {
  if (cwd === undefined || isolationMode !== "ai_account" || ownerHomeDir === undefined) return cwd;
  const normalizedHome = ownerHomeDir.endsWith("/") ? ownerHomeDir.slice(0, -1) : ownerHomeDir;
  if (normalizedHome.length > 0 && (cwd === normalizedHome || cwd.startsWith(`${normalizedHome}/`))) {
    return undefined;
  }
  return cwd;
}

class AgentLaunchServiceImpl implements AgentLaunchService {
  private readonly options: AgentLaunchServiceOptions;
  private readonly now: () => Date;
  private readonly finishedAtByAgentId = new Map<AgentId, number>();
  private readonly unsubscribeLifecycle: () => void;

  constructor(options: AgentLaunchServiceOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.unsubscribeLifecycle = options.boardService.onAgentLifecycleChange((ev) => {
      this.handleLifecycleEvent(ev);
    });
  }

  private handleLifecycleEvent(ev: AgentLifecycleEvent): void {
    if (ev.kind === "removed" || ev.kind === "terminal_finished" || (ev.kind === "updated" && ev.status === "error")) {
      this.handleAgentExited(ev.agentId);
      return;
    }
    if (ev.kind === "snapshot_reconciled" && ev.isInitial) {
      this.cleanupOrphanedPersistedAssets(ev.liveAgentIds, ev.connectedMachines);
    }
  }

  private cleanupOrphanedPersistedAssets(
    liveAgentIds: ReadonlySet<AgentId>,
    connectedMachines: ReadonlySet<MachineCode>,
  ): void {
    for (const stored of this.options.store.listStagedHookAssets()) {
      if (liveAgentIds.has(stored.agentId)) continue;
      const prefix = stored.agentId.split(":")[0] ?? "";
      const parsedCode = MachineCodeSchema.safeParse(prefix);
      if (parsedCode.success && connectedMachines.has(parsedCode.data)) {
        this.handleAgentExited(stored.agentId);
      }
    }
  }

  private handleAgentExited(agentId: AgentId): void {
    const nowMs = this.now().getTime();
    this.finishedAtByAgentId.set(agentId, nowMs);
    if (this.finishedAtByAgentId.size > 256) {
      for (const [id, ts] of this.finishedAtByAgentId.entries()) {
        if (nowMs - ts > 60_000) this.finishedAtByAgentId.delete(id);
      }
    }
    this.options.authService.revokeCredentialsForAgent(agentId);
    const stored = this.options.store.getStagedHookAssets(agentId);
    if (stored === null) return;
    this.options.store.deleteStagedHookAssets(agentId);
    const assets: StagedHookAssets = {
      location: stored.location, machineName: stored.machineName, dirPath: stored.dirPath,
      hookScriptPath: "", settingsFilePath: "", credentialFilePath: "",
    };
    void cleanupHookAssets(assets, this.options.herdrClient, this.options.remoteExecTimeoutSeconds).catch((err: unknown) => {
      this.options.logger.debug("hook_assets_cleanup_failed", { agentId, error: err });
    });
  }

  private async resolveTargetMachine(
    input: LaunchAgentInput,
  ): Promise<{ readonly ok: true; readonly target: ResolvedTargetMachine } | AgentLaunchError> {
    if (this.options.isolationService !== undefined) {
      const r = await this.options.isolationService.resolveLaunchTarget({
        ...(input.machine !== undefined ? { requestedMachine: input.machine } : {}),
        allowUnisolatedFallback: input.allowUnisolatedFallback === true,
      });
      if (!r.ok) return r;
      return {
        ok: true,
        target: {
          machineCode: r.machineCode, hcMachineName: r.hcMachineName, isolationMode: r.isolationMode,
          canReachLocalBackend: r.machineCode === LOCAL_MACHINE_CODE || r.isLocalAiAccount,
        },
      };
    }
    if (input.machine === undefined || input.machine === LOCAL_MACHINE_CODE) {
      return { ok: true, target: { machineCode: LOCAL_MACHINE_CODE, hcMachineName: null, isolationMode: "owner_account_degraded", canReachLocalBackend: true } };
    }
    const found = this.options.boardService
      .listMachineStates()
      .find((m) => m.machineCode === input.machine || m.hcMachineName === input.machine);
    if (found === undefined) return { ok: false, code: "MACHINE_NOT_FOUND", machine: input.machine };
    if (found.state !== "connected") return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: found.machineCode };
    return { ok: true, target: { machineCode: found.machineCode, hcMachineName: found.hcMachineName, isolationMode: "owner_account_degraded", canReachLocalBackend: false } };
  }

  private async stageClaudeAssets(params: {
    readonly target: ResolvedTargetMachine;
    readonly token: string;
    readonly backendUrl: string;
    readonly isWorkerRole: boolean;
  }): Promise<StagedHookAssets> {
    const stageParams = { token: params.token, backendUrl: params.backendUrl, contractVersion: CONTRACT_VERSION, isWorkerRole: params.isWorkerRole };
    if (params.target.machineCode === LOCAL_MACHINE_CODE) return stageHookAssetsLocal(stageParams, this.options.hookBaseDir);
    if (params.target.hcMachineName === null) throw new Error("remote_machine_name_missing");
    return stageHookAssetsRemote({
      herdrClient: this.options.herdrClient, machineName: params.target.hcMachineName,
      machineCode: params.target.machineCode, timeoutSeconds: this.options.remoteExecTimeoutSeconds, params: stageParams,
    });
  }

  private resolveHookBackendUrl(
    target: ResolvedTargetMachine,
    input: LaunchAgentInput,
  ): { readonly ok: true; readonly url: string | null } | AgentLaunchError {
    if (input.provider !== "claude_code") return { ok: true, url: null };
    if (!target.canReachLocalBackend && input.hookBackendUrl === undefined) {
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
    readonly isWorkerRole: boolean;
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
      isWorkerRole: params.isWorkerRole,
    });
    if (params.staged !== null) {
      this.options.store.saveStagedHookAssets({
        agentId: params.agentId,
        location: params.staged.location,
        machineName: params.staged.machineName,
        dirPath: params.staged.dirPath,
        createdAt: this.now().toISOString(),
      });
    }
    return issued.expiresAt;
  }

  async launchAgent(input: LaunchAgentInput): Promise<LaunchAgentResult> {
    const resolvedTarget = await this.resolveTargetMachine(input);
    if (!resolvedTarget.ok) return resolvedTarget;
    const urlRes = this.resolveHookBackendUrl(resolvedTarget.target, input);
    if (!urlRes.ok) return urlRes;

    const { target } = resolvedTarget;
    const launchStartedMs = this.now().getTime();
    const preparedToken = urlRes.url !== null ? this.options.authService.generateSecretToken() : null;
    let staged: StagedHookAssets | null = null;
    try {
      if (preparedToken !== null && urlRes.url !== null) {
        staged = await this.stageClaudeAssets({ target, token: preparedToken, backendUrl: urlRes.url, isWorkerRole: input.isWorkerRole });
      }
      const effectiveCwd = resolveLaunchCwd(input.cwd, target.isolationMode, this.options.ownerHomeDir);
      const terminal = await this.options.herdrDispatch.runTerminal({
        argv: buildProviderArgv({
          provider: input.provider, claudeBin: this.options.claudeBin ?? "claude", agyBin: this.options.agyBin ?? "agy",
          extraArgs: input.args, settingsFilePath: staged?.settingsFilePath ?? null,
        }),
        ...(effectiveCwd !== undefined ? { cwd: effectiveCwd } : {}),
        ...(target.hcMachineName !== null ? { on: target.hcMachineName } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        labels: {
          "orca.managed": "1",
          "orca.provider": input.provider,
          "orca.isolation": target.isolationMode,
          ...(input.isWorkerRole ? { "orca.role": "worker" } : {}),
        },
        env: buildLaunchTerminalEnv(staged, input.provider),
        noParent: true, outliveParent: true,
      });
      const { agentId, terminalId } = buildScopedIds(target.machineCode, parseHerdrAddress(terminal.address).rawLocalId);
      const credentialExpiresAt = this.bindHookCredentialIfNeeded({
        agentId, machineCode: target.machineCode, isWorkerRole: input.isWorkerRole, preparedToken, staged,
      });
      const alreadyFinished =
        terminal.state === "finished" ||
        (this.finishedAtByAgentId.get(agentId) ?? 0) >= launchStartedMs;
      if (alreadyFinished) this.handleAgentExited(agentId);
      this.options.logger.operation("agent_launched", {
        agentId, provider: input.provider, machineCode: target.machineCode,
        isolationMode: target.isolationMode, hookInstalled: staged !== null,
      });
      return {
        ok: true,
        output: {
          agentId, terminalId, machineCode: target.machineCode, hcAddress: terminal.address,
          provider: input.provider, hookInstalled: staged !== null, credentialExpiresAt, isolationMode: target.isolationMode,
        },
      };
    } catch (err: unknown) {
      await this.rollbackStagedAssets(staged);
      return { ok: false, code: "AGENT_LAUNCH_FAILED", reason: err instanceof Error ? err.message.slice(0, 180) : "launch_failed" };
    }
  }

  close(): void {
    this.unsubscribeLifecycle();
  }
}

export function createAgentLaunchService(
  options: AgentLaunchServiceOptions,
): AgentLaunchService {
  return new AgentLaunchServiceImpl(options);
}
