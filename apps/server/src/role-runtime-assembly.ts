import { join } from "node:path";
import {
  LOCAL_MACHINE_CODE,
  type AgentId,
  type AgentProvider,
  type MachineCode,
  type ProjectId,
} from "@orca-board/contract";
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
import type { IsolationService } from "./service/isolation/isolation-types.ts";
import { createOwnerRoleSpawnService, type OwnerRoleSpawnService } from "./service/owner-role-spawn-service.ts";

const MAX_TAIL_WINDOW_BYTES = 2 * 1024 * 1024;
const HEAD_WINDOW_BYTES = 512 * 1024;
const DUAL_TAIL_WINDOW_BYTES = 1536 * 1024;

interface TranscriptSourceDeps {
  readonly boardService: BoardService;
  readonly sessionLocator: SessionLocatorPort;
  readonly herdrClient: HerdrClientPort;
  readonly store: StoragePort;
  readonly remoteQueue: PerMachineSerialQueue;
  readonly remoteExecTimeoutSeconds: number;
  readonly localFileReader: FileSliceReaderPort;
}

function alignTailToLineBoundary(text: string, startedMidFile: boolean): string {
  if (!startedMidFile) return text;
  const firstNewline = text.indexOf("\n");
  return firstNewline >= 0 ? text.slice(firstNewline + 1) : text;
}

function alignHeadToLineBoundary(text: string, truncatedAtEnd: boolean): string {
  if (!truncatedAtEnd) return text;
  const lastNewline = text.lastIndexOf("\n");
  return lastNewline >= 0 ? text.slice(0, lastNewline) : text;
}

async function readTailWindowUtf8(
  reader: FileSliceReaderPort,
  filePath: string,
  maxBytes: number = MAX_TAIL_WINDOW_BYTES,
): Promise<string | null> {
  const info = await reader.statFile(filePath);
  if (!info.exists || info.sizeBytes === 0) return null;
  const startOffset = Math.max(0, info.sizeBytes - maxBytes);
  const length = info.sizeBytes - startOffset;
  const slice = await reader.readRange(filePath, startOffset, length);
  if (!slice.exists) return null;
  return alignTailToLineBoundary(slice.bytes.toString("utf8"), startOffset > 0);
}

async function readHeadAndTailWindowUtf8(
  reader: FileSliceReaderPort,
  filePath: string,
): Promise<string | null> {
  const info = await reader.statFile(filePath);
  if (!info.exists || info.sizeBytes === 0) return null;
  if (info.sizeBytes <= HEAD_WINDOW_BYTES + DUAL_TAIL_WINDOW_BYTES) {
    const whole = await reader.readRange(filePath, 0, info.sizeBytes);
    return whole.exists ? whole.bytes.toString("utf8") : null;
  }
  const headSlice = await reader.readRange(filePath, 0, HEAD_WINDOW_BYTES);
  const tailOffset = info.sizeBytes - DUAL_TAIL_WINDOW_BYTES;
  const tailSlice = await reader.readRange(filePath, tailOffset, DUAL_TAIL_WINDOW_BYTES);
  const headText = headSlice.exists ? alignHeadToLineBoundary(headSlice.bytes.toString("utf8"), true) : "";
  const tailText = tailSlice.exists ? alignTailToLineBoundary(tailSlice.bytes.toString("utf8"), true) : "";
  const combined = `${headText}\n${tailText}`.trim();
  return combined.length > 0 ? combined : null;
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
  req: {
    readonly agentId: AgentId;
    readonly provider: AgentProvider;
    readonly machineCode: MachineCode;
    readonly hcMachineName: string | null;
    readonly window?: "tail" | "head_and_tail";
  },
): Promise<string | null> {
  const reader = pickReaderForMachine(deps, req.machineCode, req.hcMachineName);
  if (reader === null) return null;
  const readWindow = (filePath: string): Promise<string | null> =>
    req.window === "head_and_tail"
      ? readHeadAndTailWindowUtf8(reader, filePath)
      : readTailWindowUtf8(reader, filePath);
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
      return readWindow(located.session.filePath);
    }
  }
  const persisted = deps.store.listConversationSessions(req.agentId);
  const latest = persisted.find((s) => s.isCurrent) ?? persisted[persisted.length - 1];
  return latest?.filePath !== undefined && latest.filePath !== null ? readWindow(latest.filePath) : null;
}

async function readRoleAuxFile(
  deps: TranscriptSourceDeps,
  req: { readonly location: "local" | "remote"; readonly machineName: string | null; readonly filePath: string },
): Promise<string | null> {
  if (req.location === "local") {
    return readTailWindowUtf8(deps.localFileReader, req.filePath);
  }
  if (req.machineName === null) return null;
  const remoteReader = createRemoteFileSliceReader({
    herdrClient: deps.herdrClient,
    machineName: req.machineName,
    machineCode: "m2",
    timeoutSeconds: deps.remoteExecTimeoutSeconds,
    queue: deps.remoteQueue,
  });
  return readTailWindowUtf8(remoteReader, req.filePath);
}

function createDefaultTranscriptSource(deps: TranscriptSourceDeps): RoleTranscriptSourcePort {
  return {
    readTranscriptText: (req) => readRoleTranscriptText(deps, req),
    readAuxiliaryTextFile: (req) => readRoleAuxFile(deps, req),
  };
}

function findLiveProjectCwd(
  boardService: BoardService,
  projectId: ProjectId,
  machineCode: MachineCode,
): string | null {
  const group = boardService.listAgents({ kind: "owner" }).projects.find((item) => item.id === projectId);
  if (group === undefined) return null;
  for (const agent of group.agents) {
    if (agent.machineCode !== machineCode) continue;
    const term = boardService.getAgentRuntime(agent.id)?.terminal;
    if (term !== undefined && term !== null && term.cwd.trim().length > 0) return term.cwd.trim();
  }
  for (const termSummary of group.terminals ?? []) {
    if (termSummary.machineCode !== machineCode) continue;
    const term = boardService.getTerminalRuntime(termSummary.id)?.terminal;
    if (term !== undefined && term !== null && term.cwd.trim().length > 0) return term.cwd.trim();
  }
  return null;
}

function createDefaultProjectCwdResolver(
  boardService: BoardService,
  store: StoragePort,
): (projectId: ProjectId, machineCode: MachineCode) => string | null {
  return (projectId, machineCode) => {
    const liveCwd = findLiveProjectCwd(boardService, projectId, machineCode);
    if (liveCwd !== null) return liveCwd;
    const previous = store.roleRuntime.listRoleInstances(true).find(
      (rec) =>
        rec.roleInstance.projectId === projectId &&
        rec.roleInstance.machineCode === machineCode &&
        typeof rec.workingDir === "string" &&
        rec.workingDir.trim().length > 0,
    );
    return previous?.workingDir ?? null;
  };
}

export interface AssembleRoleRuntimeOptions {
  readonly staticConfig: ServerConfig;
  readonly useStaticConfigOnly?: boolean;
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
  readonly isolationService?: IsolationService;
  readonly isolationChecker?: IsolationCheckerPort;
  readonly transcriptSource?: RoleTranscriptSourcePort;
  readonly resolveProjectCwd?: (projectId: ProjectId, machineCode: MachineCode) => string | null;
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
    ...(options.isolationService !== undefined ? { isolationService: options.isolationService } : {}),
    ownerHomeDir: options.homeDir,
    hookBaseDir: join(options.staticConfig.paths.stateDir, "hooks"),
    getLocalApiBaseUrl: options.getLocalApiBaseUrl,
    remoteExecTimeoutSeconds: options.staticConfig.herdr.remote_exec_timeout_seconds,
    ...(options.claudeBin !== undefined ? { claudeBin: options.claudeBin } : {}),
    ...(options.agyBin !== undefined ? { agyBin: options.agyBin } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  const loadLiveConfig = (): ServerConfig =>
    options.useStaticConfigOnly === true
      ? options.staticConfig
      : loadServerConfig(options.configOptions);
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
  const resolveProjectCwd =
    options.resolveProjectCwd ?? createDefaultProjectCwdResolver(options.boardService, options.store);
  const roleRuntime = createHubRoleRuntime({
    herdrDispatch: options.herdrDispatch, herdrClient: options.herdrClient,
    boardService: options.boardService, authService: options.authService,
    store: options.store, logger: options.logger, loadLiveConfig,
    getLocalApiBaseUrl: options.getLocalApiBaseUrl, quotaAdapter, resolveProjectCwd,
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
