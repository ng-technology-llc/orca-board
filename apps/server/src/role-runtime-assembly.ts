import { readFileSync } from "node:fs";
import { LOCAL_MACHINE_CODE, type AgentId, type AgentProvider, type MachineCode } from "@orca-board/contract";
import { createAccountPoolQuotaAdapter, type AccountPoolQuotaPort } from "./adapters/account-pool-quota.ts";
import { loadServerConfig, type LoadConfigOptions, type ServerConfig } from "./adapters/config.ts";
import type { SessionLocatorPort } from "./adapters/conversation-types.ts";
import type { HerdrDispatchPort } from "./adapters/herdr-dispatch.ts";
import type { HerdrClientPort } from "./adapters/herdr-types.ts";
import { createLocalFileSliceReader, type FileSliceReaderPort } from "./adapters/local-file-slice-reader.ts";
import type { ServerLogger } from "./adapters/logger.ts";
import { createRemoteFileSliceReader, type PerMachineSerialQueue } from "./adapters/remote-file-slice-reader.ts";
import type { StoragePort } from "./adapters/sqlite-store.ts";
import type { ApiRouteHandler } from "./api/orpc-shared.ts";
import { createOwnerRoleSpawnRouteHandler } from "./api/owner-role-spawn-route.ts";
import { createAgentLaunchService, type AgentLaunchService } from "./service/agent-launch-service.ts";
import type { AuthService } from "./service/auth-service.ts";
import type { BoardService } from "./service/board-service.ts";
import {
  createHubRoleRuntime,
  type HubRoleRuntimeService,
  type IsolationCheckerPort,
  type RoleTranscriptSourcePort,
} from "./service/hub/runtime/index.ts";
import { createOwnerRoleSpawnService, type OwnerRoleSpawnService } from "./service/owner-role-spawn-service.ts";

const MAX_TRANSCRIPT_INSPECT_BYTES = 2 * 1024 * 1024;

interface TranscriptSourceDeps {
  readonly boardService: BoardService;
  readonly sessionLocator: SessionLocatorPort;
  readonly herdrClient: HerdrClientPort;
  readonly store: StoragePort;
  readonly remoteQueue: PerMachineSerialQueue;
  readonly remoteExecTimeoutSeconds: number;
  readonly localFileReader: FileSliceReaderPort;
}

async function readSliceUtf8(reader: FileSliceReaderPort, filePath: string): Promise<string | null> {
  const info = await reader.statFile(filePath);
  if (!info.exists || info.sizeBytes === 0) return null;
  const slice = await reader.readRange(filePath, 0, Math.min(info.sizeBytes, MAX_TRANSCRIPT_INSPECT_BYTES));
  return slice.exists ? slice.bytes.toString("utf8") : null;
}

function pickReaderForMachine(
  deps: TranscriptSourceDeps,
  machineCode: MachineCode,
  hcMachineName: string | null,
): FileSliceReaderPort | null {
  if (machineCode === LOCAL_MACHINE_CODE) return deps.localFileReader;
  if (hcMachineName === null) return null;
  return createRemoteFileSliceReader({
    herdrClient: deps.herdrClient,
    machineName: hcMachineName,
    machineCode,
    timeoutSeconds: deps.remoteExecTimeoutSeconds,
    queue: deps.remoteQueue,
  });
}

async function readRoleTranscriptText(
  deps: TranscriptSourceDeps,
  req: { readonly agentId: AgentId; readonly provider: AgentProvider; readonly machineCode: MachineCode; readonly hcMachineName: string | null },
): Promise<string | null> {
  const reader = pickReaderForMachine(deps, req.machineCode, req.hcMachineName);
  if (reader === null) return null;
  const runtime = deps.boardService.getAgentRuntime(req.agentId);
  if (runtime !== null && runtime.terminal !== null && runtime.terminal.state === "live") {
    const located = await deps.sessionLocator.locate({
      provider: req.provider,
      machineCode: req.machineCode,
      hcMachineName: runtime.machineInfo.hcMachineName,
      machineConnected: runtime.machineInfo.machineConnected,
      rootPid: runtime.terminal.pid ?? null,
      foregroundPid: runtime.terminal.foreground?.pid ?? null,
      cwd: runtime.terminal.foreground?.cwd ?? runtime.terminal.cwd,
    });
    if (located.kind === "located" && located.session.fileExists) {
      return readSliceUtf8(reader, located.session.filePath);
    }
  }
  const persisted = deps.store.listConversationSessions(req.agentId);
  const latest = persisted.find((s) => s.isCurrent) ?? persisted[persisted.length - 1];
  return latest?.filePath !== undefined && latest.filePath !== null ? readSliceUtf8(reader, latest.filePath) : null;
}

async function readRoleAuxFile(
  deps: TranscriptSourceDeps,
  req: { readonly location: "local" | "remote"; readonly machineName: string | null; readonly filePath: string },
): Promise<string | null> {
  if (req.location === "local") {
    try {
      return readFileSync(req.filePath, "utf8");
    } catch (err: unknown) {
      if (err instanceof Error) return null;
      throw err;
    }
  }
  if (req.machineName === null) return null;
  const remoteReader = createRemoteFileSliceReader({
    herdrClient: deps.herdrClient,
    machineName: req.machineName,
    machineCode: "m2",
    timeoutSeconds: deps.remoteExecTimeoutSeconds,
    queue: deps.remoteQueue,
  });
  return readSliceUtf8(remoteReader, req.filePath);
}

function createDefaultTranscriptSource(deps: TranscriptSourceDeps): RoleTranscriptSourcePort {
  return {
    readTranscriptText: (req) => readRoleTranscriptText(deps, req),
    readAuxiliaryTextFile: (req) => readRoleAuxFile(deps, req),
  };
}

export interface AssembleRoleRuntimeOptions {
  readonly staticConfig: ServerConfig;
  readonly configOptions?: LoadConfigOptions;
  readonly herdrDispatch: HerdrDispatchPort;
  readonly herdrClient: HerdrClientPort;
  readonly boardService: BoardService;
  readonly authService: AuthService;
  readonly store: StoragePort;
  readonly sessionLocator: SessionLocatorPort;
  readonly remoteQueue: PerMachineSerialQueue;
  readonly localFileReader?: FileSliceReaderPort;
  readonly quotaAdapter?: AccountPoolQuotaPort;
  readonly isolationChecker?: IsolationCheckerPort;
  readonly transcriptSource?: RoleTranscriptSourcePort;
  readonly claudeBin?: string;
  readonly agyBin?: string;
  readonly logger: ServerLogger;
  readonly getLocalApiBaseUrl: () => string;
  readonly homeDir: string;
  readonly now?: () => Date;
}

export interface AssembledRoleRuntime {
  readonly agentLaunchService: AgentLaunchService;
  readonly roleRuntime: HubRoleRuntimeService;
  readonly ownerRoleSpawnService: OwnerRoleSpawnService;
  readonly ownerRoleSpawnRoute: ApiRouteHandler;
}

export function assembleRoleRuntime(options: AssembleRoleRuntimeOptions): AssembledRoleRuntime {
  const agentLaunchService = createAgentLaunchService({
    authService: options.authService, boardService: options.boardService, herdrClient: options.herdrClient,
    herdrDispatch: options.herdrDispatch, store: options.store, logger: options.logger,
    getLocalApiBaseUrl: options.getLocalApiBaseUrl,
    remoteExecTimeoutSeconds: options.staticConfig.herdr.remote_exec_timeout_seconds,
    ...(options.claudeBin !== undefined ? { claudeBin: options.claudeBin } : {}),
    ...(options.agyBin !== undefined ? { agyBin: options.agyBin } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  const loadLiveConfig = (): ServerConfig => {
    if (options.configOptions === undefined) return options.staticConfig;
    try {
      return loadServerConfig(options.configOptions);
    } catch (err: unknown) {
      options.logger.warn("role_live_config_reload_failed", { error: err });
      return options.staticConfig;
    }
  };
  const transcriptSource =
    options.transcriptSource ??
    createDefaultTranscriptSource({
      boardService: options.boardService, sessionLocator: options.sessionLocator,
      herdrClient: options.herdrClient, store: options.store, remoteQueue: options.remoteQueue,
      remoteExecTimeoutSeconds: options.staticConfig.herdr.remote_exec_timeout_seconds,
      localFileReader: options.localFileReader ?? createLocalFileSliceReader(),
    });
  const quotaAdapter =
    options.quotaAdapter ??
    createAccountPoolQuotaAdapter({
      herdrClient: options.herdrClient,
      ...(options.now !== undefined ? { now: options.now } : {}),
    });
  const roleRuntime = createHubRoleRuntime({
    herdrDispatch: options.herdrDispatch, herdrClient: options.herdrClient,
    boardService: options.boardService, authService: options.authService,
    store: options.store, logger: options.logger, loadLiveConfig,
    getLocalApiBaseUrl: options.getLocalApiBaseUrl, quotaAdapter,
    ...(options.isolationChecker !== undefined ? { isolationChecker: options.isolationChecker } : {}),
    transcriptSource, homeDir: options.homeDir,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  const ownerRoleSpawnService = createOwnerRoleSpawnService(roleRuntime);
  const ownerRoleSpawnRoute = createOwnerRoleSpawnRouteHandler({
    authService: options.authService, ownerRoleSpawnService, logger: options.logger,
  });
  return { agentLaunchService, roleRuntime, ownerRoleSpawnService, ownerRoleSpawnRoute };
}
