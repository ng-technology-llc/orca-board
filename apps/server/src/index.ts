import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ServerType } from "@hono/node-server";
import type { MachineCode, ProjectId } from "@orca-board/contract";
import type { AccountPoolQuotaPort } from "./adapters/account-pool-quota.ts";
import { ConfigValidationError, loadServerConfig, type LoadConfigOptions, type ServerConfig } from "./adapters/config.ts";
import type { SessionLocatorPort } from "./adapters/conversation-types.ts";
import { createOwnerCredentialFileStore } from "./adapters/credential-file.ts";
import { createHerdrClient } from "./adapters/herdr-client.ts";
import { createDeniedHerdrDispatch, createHerdrDispatch, type HerdrDispatchPort } from "./adapters/herdr-dispatch.ts";
import type { HerdrClientPort } from "./adapters/herdr-types.ts";
import type { FileSliceReaderPort } from "./adapters/local-file-slice-reader.ts";
import { ServerAlreadyRunningError, type ExclusiveFileLock } from "./adapters/lock.ts";
import type { ServerLogger } from "./adapters/logger.ts";
import type { OwnerSideTcpProbeFn } from "./adapters/process-tree.ts";
import { createProjectResolver, type ProjectResolverPort } from "./adapters/project-resolver.ts";
import { PerMachineSerialQueue } from "./adapters/remote-file-slice-reader.ts";
import { createSessionLocator } from "./adapters/session-locator.ts";
import { createSqliteStoreBundle, type SqliteStoreBundle } from "./adapters/sqlite-store-bundle.ts";
import type { StoragePort } from "./adapters/sqlite-store.ts";
import { API_PREFIX, createHttpApp } from "./api/http-app.ts";
import { createFrontGateRouteHandler } from "./api/front-gate-route.ts";
import { createOwnerLaunchRouteHandler } from "./api/owner-launch-route.ts";
import { createOwnerSendRouteHandler } from "./api/owner-send-route.ts";
import { assembleFrontGateService, reloadFrontGateOwnerQuotes, type FrontGateOutboundPorts, type FrontGateService, type FrontGateStoragePort } from "./front-gate-assembly.ts";
import { assembleIsolationService, type IsolationService } from "./isolation-assembly.ts";
import type { OwnerHostInspectorDeps } from "./service/isolation/owner-host-inspector.ts";
import { assembleRoleRuntime, type AssembledRoleRuntime } from "./role-runtime-assembly.ts";
import { attachPreStartupErrorHandlers, attachProcessLifecycleHandlers, closeHttpServerGracefully, isServiceModeEnv, listenHttpServer, recordStartupFailure, type EphemeralLoopbackProbeServer } from "./server-lifecycle.ts";
import { assertServerRuntimeNotOwnerCopy, assertServerStartupEnvNotOwnerCopy } from "./server-owner-copy-guard.ts";
import { createDefaultLoggerAndLock, resolveBoardStaticReader, resolveEffectiveHomeDir, resolveHerdrEnv } from "./server-bootstrap.ts";
import { createAgentActionService, type AgentActionService } from "./service/agent-action-service.ts";
import type { AgentLaunchService } from "./service/agent-launch-service.ts";
import { createAuthService, type AuthService } from "./service/auth-service.ts";
import { createBoardService, type BoardService } from "./service/board-service.ts";
import { createConversationService, type ConversationService } from "./service/conversation-service.ts";
import { createBoardEventBus, type BoardEventBus } from "./service/event-bus.ts";
import type { IsolationCheckerPort, RoleTranscriptSourcePort } from "./service/hub/runtime/index.ts";
import type { OwnerRoleSpawnService } from "./service/owner-role-spawn-service.ts";
import { createOwnerSendService, type OwnerSendService } from "./service/owner-send-service.ts";
import { createQuestionService, type QuestionService } from "./service/question-service.ts";
import { StagedImageStore } from "./service/staged-image-store.ts";

export {
  API_PREFIX, ConfigValidationError, ServerAlreadyRunningError, loadServerConfig,
  type AgentActionService, type AgentLaunchService, type AuthService, type BoardEventBus,
  type BoardService, type ConversationService, type EphemeralLoopbackProbeServer,
  type FileSliceReaderPort, type FrontGateOutboundPorts,
  type FrontGateService, type FrontGateStoragePort, type HerdrClientPort, type HerdrDispatchPort,
  type IsolationCheckerPort, type IsolationService, type LoadConfigOptions,
  type OwnerSendService, type ProjectResolverPort, type QuestionService, type ServerConfig,
  type ServerLogger, type SessionLocatorPort, type StoragePort,
};
export * from "./service/hub/index.ts";

export interface StartServerOptions {
  readonly config?: ServerConfig; readonly configOptions?: LoadConfigOptions;
  readonly herdrClient?: HerdrClientPort; readonly herdrDispatch?: HerdrDispatchPort;
  readonly projectResolver?: ProjectResolverPort; readonly sessionLocator?: SessionLocatorPort;
  readonly localFileReader?: FileSliceReaderPort; readonly frontGatePorts?: Partial<FrontGateOutboundPorts>;
  readonly openLoopbackProbeServer?: () => Promise<EphemeralLoopbackProbeServer>;
  readonly runOwnerSideTcpProbe?: OwnerSideTcpProbeFn; readonly hostInspectorDeps?: OwnerHostInspectorDeps;
  readonly claudeHomeDir?: string; readonly claudeBin?: string; readonly agyBin?: string;
  readonly quotaAdapter?: AccountPoolQuotaPort; readonly isolationChecker?: IsolationCheckerPort;
  readonly transcriptSource?: RoleTranscriptSourcePort;
  readonly resolveProjectCwd?: (projectId: ProjectId, machineCode: MachineCode) => string | null;
  readonly logger?: ServerLogger; readonly boardDistDir?: string; readonly now?: () => Date;
}

export interface RunningServer {
  readonly config: ServerConfig; readonly host: string; readonly port: number;
  readonly baseUrl: string; readonly startedAt: string; readonly ownerToken: string;
  readonly authService: AuthService; readonly boardService: BoardService;
  readonly conversationService: ConversationService; readonly agentActionService: AgentActionService;
  readonly ownerSendService: OwnerSendService; readonly questionService: QuestionService;
  readonly agentLaunchService: AgentLaunchService; readonly frontGateService: FrontGateService;
  readonly frontGateStore: FrontGateStoragePort; readonly ownerRoleSpawnService: OwnerRoleSpawnService;
  readonly isolationService: IsolationService; readonly store: StoragePort; readonly logger: ServerLogger;
  isShuttingDown(): boolean; stop(): Promise<void>;
}

interface AssembledRuntime {
  readonly store: StoragePort; readonly hubStateWriter: SqliteStoreBundle["stateWriter"];
  readonly frontGateStore: FrontGateStoragePort; readonly herdrClient: HerdrClientPort;
  readonly remoteQueue: PerMachineSerialQueue; readonly authService: AuthService;
  readonly ownerToken: string; readonly boardService: BoardService;
  readonly conversationService: ConversationService; readonly agentActionService: AgentActionService;
  readonly ownerSendService: OwnerSendService; readonly questionService: QuestionService;
  readonly agentLaunchService: AgentLaunchService; readonly frontGateService: FrontGateService;
  readonly roleRuntimeBundle: AssembledRoleRuntime; readonly isolationService: IsolationService;
  readonly boundPortRef: { port: number };
}

function resolveHerdrAdapters(config: ServerConfig, logger: ServerLogger, options?: StartServerOptions): { readonly herdrClient: HerdrClientPort; readonly herdrDispatch: HerdrDispatchPort } {
  const herdrEnv = resolveHerdrEnv(options?.configOptions?.env);
  const envOpt = herdrEnv !== undefined ? { env: herdrEnv } : {};
  const herdrClient = options?.herdrClient ?? createHerdrClient({
    bin: config.herdr.bin, ...envOpt, reconnectInitialMs: config.herdr.reconnect_initial_ms,
    reconnectMaxMs: config.herdr.reconnect_max_ms, heartbeatTimeoutMs: config.herdr.heartbeat_timeout_ms, logger,
  });
  const herdrDispatch = options?.herdrDispatch ?? (options?.herdrClient !== undefined
    ? createDeniedHerdrDispatch("herdrDispatch not provided with custom herdrClient")
    : createHerdrDispatch({ bin: config.herdr.bin, ...envOpt, logger }));
  return { herdrClient, herdrDispatch };
}

function assembleRoleAndIsolationBundles(params: {
  readonly config: ServerConfig; readonly logger: ServerLogger; readonly homeDir: string;
  readonly boundPortRef: { port: number }; readonly herdrClient: HerdrClientPort; readonly herdrDispatch: HerdrDispatchPort;
  readonly boardService: BoardService; readonly authService: AuthService; readonly store: StoragePort;
  readonly sessionLocator: SessionLocatorPort; readonly remoteQueue: PerMachineSerialQueue; readonly options?: StartServerOptions;
}): { readonly isolationService: IsolationService; readonly roleRuntimeBundle: AssembledRoleRuntime } {
  const { config, options, boundPortRef } = params;
  const nowOpt = options?.now !== undefined ? { now: options.now } : {};
  const isolationService = assembleIsolationService({
    config, boardService: params.boardService, herdrClient: params.herdrClient, isolationStore: params.store.isolation,
    listRegisteredMachines: () => params.store.listMachines(), logger: params.logger, homeDir: params.homeDir,
    getBackendPort: () => boundPortRef.port,
    ...(options?.configOptions?.env !== undefined ? { env: options.configOptions.env } : {}),
    ...(options?.openLoopbackProbeServer !== undefined ? { openLoopbackProbeServer: options.openLoopbackProbeServer } : {}),
    ...(options?.runOwnerSideTcpProbe !== undefined ? { runOwnerSideTcpProbe: options.runOwnerSideTcpProbe } : {}),
    ...(options?.hostInspectorDeps !== undefined ? { hostInspectorDeps: options.hostInspectorDeps } : {}), ...nowOpt,
  });
  const roleRuntimeBundle = assembleRoleRuntime({
    staticConfig: config, useStaticConfigOnly: options?.config !== undefined,
    herdrDispatch: params.herdrDispatch, herdrClient: params.herdrClient, boardService: params.boardService,
    authService: params.authService, store: params.store, sessionLocator: params.sessionLocator,
    remoteQueue: params.remoteQueue, logger: params.logger, homeDir: params.homeDir, isolationService,
    isolationChecker: options?.isolationChecker ?? isolationService,
    getLocalApiBaseUrl: () => `http://${config.server.host}:${String(boundPortRef.port)}${API_PREFIX}`,
    ...(options?.configOptions !== undefined ? { configOptions: options.configOptions } : {}), ...(options?.localFileReader !== undefined ? { localFileReader: options.localFileReader } : {}),
    ...(options?.quotaAdapter !== undefined ? { quotaAdapter: options.quotaAdapter } : {}), ...(options?.transcriptSource !== undefined ? { transcriptSource: options.transcriptSource } : {}),
    ...(options?.resolveProjectCwd !== undefined ? { resolveProjectCwd: options.resolveProjectCwd } : {}),
    ...(options?.claudeBin !== undefined ? { claudeBin: options.claudeBin } : {}), ...(options?.agyBin !== undefined ? { agyBin: options.agyBin } : {}), ...nowOpt,
  });
  return { isolationService, roleRuntimeBundle };
}

function assembleRuntime(config: ServerConfig, logger: ServerLogger, options?: StartServerOptions): AssembledRuntime {
  const nowOpt = options?.now !== undefined ? { now: options.now } : {};
  const homeDir = resolveEffectiveHomeDir(options);
  const homeOpt = { homeDir };
  const { store, stateWriter: hubStateWriter, frontGateStore } = createSqliteStoreBundle({ dbFile: config.paths.dbFile, backupsDir: config.paths.backupsDir, ...nowOpt });
  const authService = createAuthService({
    store, logger, credentialFileStore: createOwnerCredentialFileStore(config.paths.credentialsFile),
    ownerTokenOverride: config.ownerTokenOverride, oneTimeCodeTtlSeconds: config.server.one_time_code_ttl_seconds, ...nowOpt,
  });
  const { herdrClient, herdrDispatch } = resolveHerdrAdapters(config, logger, options);
  const projectResolver = options?.projectResolver ?? createProjectResolver({
    herdrClient, cacheTtlMs: config.herdr.project_cache_ttl_ms, remoteExecTimeoutSeconds: config.herdr.remote_exec_timeout_seconds, logger,
  });
  const eventBus = createBoardEventBus({
    store, retentionMaxEvents: config.server.sse_retention_max_events, retentionMaxHours: config.server.sse_retention_max_hours, ...nowOpt,
  });
  const boardService = createBoardService({
    herdrClient, projectResolver, store, eventBus, logger, activityThrottleMs: config.server.activity_throttle_ms,
    crashedAgentRetentionHours: config.server.crashed_agent_retention_hours, machinePollIntervalMs: config.herdr.machine_poll_interval_ms,
    extraKnownCommands: config.agents.known_commands, ...homeOpt, ...nowOpt,
  });
  const remoteQueue = new PerMachineSerialQueue();
  const sessionLocator = options?.sessionLocator ?? createSessionLocator({
    herdrClient, remoteQueue, remoteExecTimeoutSeconds: config.herdr.remote_exec_timeout_seconds,
    ...(options?.claudeHomeDir !== undefined ? { claudeHomeDir: options.claudeHomeDir } : {}),
  });
  const conversationService = createConversationService({
    boardService, herdrClient, store, sessionLocator, logger, remoteQueue, remoteExecTimeoutSeconds: config.herdr.remote_exec_timeout_seconds,
    ...(options?.localFileReader !== undefined ? { localFileReader: options.localFileReader } : {}), ...homeOpt, ...nowOpt,
  });
  const stagedImages = new StagedImageStore({ herdrClient, logger, ...nowOpt });
  const agentActionService = createAgentActionService({ boardService, herdrClient, logger, stagedImages, ...nowOpt });
  const frontGateService = assembleFrontGateService({
    config, frontGateStore, boardService, herdrClient, logger, homeDir,
    ...(options?.configOptions?.env !== undefined ? { env: options.configOptions.env } : {}),
    ...(options?.frontGatePorts !== undefined ? { portOverrides: options.frontGatePorts } : {}), ...nowOpt,
  });
  const ownerSendService = createOwnerSendService({
    boardService, conversationService, stagedImages, herdrClient, herdrDispatch, logger, remoteQueue,
    remoteExecTimeoutSeconds: config.herdr.remote_exec_timeout_seconds,
    onOwnerMessageSent: (text) => { frontGateService.recordOwnerMessage(text); }, ...nowOpt,
  });
  const questionService = createQuestionService({
    boardService, conversationService, store, logger,
    onOwnerMessageSent: (text) => { frontGateService.recordOwnerMessage(text); }, ...homeOpt, ...nowOpt,
  });
  const boundPortRef = { port: config.server.port };
  const { isolationService, roleRuntimeBundle } = assembleRoleAndIsolationBundles({
    config, logger, homeDir, boundPortRef, herdrClient, herdrDispatch, boardService, authService, store, sessionLocator, remoteQueue,
    ...(options !== undefined ? { options } : {}),
  });
  return { store, hubStateWriter, frontGateStore, herdrClient, remoteQueue, authService, ownerToken: authService.ensureOwnerToken(), boardService, conversationService, agentActionService, ownerSendService, questionService, agentLaunchService: roleRuntimeBundle.agentLaunchService, frontGateService, roleRuntimeBundle, isolationService, boundPortRef };
}

function stopRuntimeServices(runtime: AssembledRuntime): Promise<void> {
  runtime.roleRuntimeBundle.roleRuntime.close(); runtime.agentLaunchService.close();
  runtime.questionService.close(); runtime.agentActionService.close(); runtime.conversationService.close();
  return runtime.boardService.stop();
}

function createRunningServerHandle(params: {
  readonly config: ServerConfig; readonly boundPort: number; readonly startedAt: string;
  readonly runtime: AssembledRuntime; readonly httpServer: ServerType; readonly lock: ExclusiveFileLock;
  readonly logger: ServerLogger; readonly shutdownState: { shuttingDown: boolean };
}): RunningServer {
  let stopPromise: Promise<void> | null = null;
  const performStop = async (): Promise<void> => {
    params.shutdownState.shuttingDown = true;
    const httpClosePromise = closeHttpServerGracefully(params.httpServer, params.config.server.shutdown_grace_ms);
    await stopRuntimeServices(params.runtime);
    const closeOutcome = await httpClosePromise;
    params.runtime.store.close();
    params.lock.release();
    params.logger.operation("server_stopped", { forcedHttpClose: closeOutcome.forced });
  };
  return {
    config: params.config, host: params.config.server.host, port: params.boundPort,
    baseUrl: `http://${params.config.server.host}:${String(params.boundPort)}`,
    startedAt: params.startedAt, ownerToken: params.runtime.ownerToken,
    authService: params.runtime.authService, boardService: params.runtime.boardService,
    conversationService: params.runtime.conversationService, agentActionService: params.runtime.agentActionService,
    ownerSendService: params.runtime.ownerSendService, questionService: params.runtime.questionService,
    agentLaunchService: params.runtime.agentLaunchService, frontGateService: params.runtime.frontGateService,
    frontGateStore: params.runtime.frontGateStore, ownerRoleSpawnService: params.runtime.roleRuntimeBundle.ownerRoleSpawnService,
    isolationService: params.runtime.isolationService, store: params.runtime.store, logger: params.logger,
    isShuttingDown(): boolean { return params.shutdownState.shuttingDown; },
    stop(): Promise<void> { stopPromise ??= performStop(); return stopPromise; },
  };
}

export async function startServer(options?: StartServerOptions): Promise<RunningServer> {
  if (options?.config === undefined) assertServerStartupEnvNotOwnerCopy(options?.configOptions);
  const config = options?.config ?? loadServerConfig(options?.configOptions);
  assertServerRuntimeNotOwnerCopy(config.paths, config.server.port);
  const { logger, lock } = createDefaultLoggerAndLock(config, options);
  const startedAt = (options?.now ?? (() => new Date()))().toISOString();
  const shutdownState = { shuttingDown: false };
  let runtime: AssembledRuntime | null = null;
  let httpServer: ServerType | null = null;
  try {
    runtime = assembleRuntime(config, logger, options);
    await reloadFrontGateOwnerQuotes({
      frontGateService: runtime.frontGateService, store: runtime.store, herdrClient: runtime.herdrClient,
      remoteQueue: runtime.remoteQueue, remoteExecTimeoutSeconds: config.herdr.remote_exec_timeout_seconds,
      logger, ...(options?.localFileReader !== undefined ? { localFileReader: options.localFileReader } : {}),
    });
    await runtime.boardService.start();
    const readBoardStaticAsset = resolveBoardStaticReader(options);
    const app = createHttpApp({
      authService: runtime.authService, boardService: runtime.boardService,
      conversationService: runtime.conversationService, agentActionService: runtime.agentActionService,
      questionService: runtime.questionService,
      extraHandlers: [
        createOwnerSendRouteHandler({ authService: runtime.authService, ownerSendService: runtime.ownerSendService, logger }),
        createOwnerLaunchRouteHandler({ authService: runtime.authService, agentLaunchService: runtime.agentLaunchService, logger }),
        createFrontGateRouteHandler({ authService: runtime.authService, frontGateService: runtime.frontGateService, isolationService: runtime.isolationService, logger }),
        runtime.roleRuntimeBundle.ownerRoleSpawnRoute,
      ],
      logger, sseHeartbeatSeconds: config.server.sse_heartbeat_seconds,
      ...(readBoardStaticAsset !== undefined ? { readBoardStaticAsset } : {}),
      isShuttingDown: () => shutdownState.shuttingDown, pid: process.pid, startedAt,
    });
    const listened = await listenHttpServer((req) => app.fetch(req), config.server.host, config.server.port, () => shutdownState.shuttingDown);
    runtime.boundPortRef.port = listened.boundPort;
    httpServer = listened.server;
    await runtime.isolationService.runStartupCheck();
    logger.operation("server_started", { host: config.server.host, port: listened.boundPort, isolated: config.paths.isolated });
    return createRunningServerHandle({ config, boundPort: listened.boundPort, startedAt, runtime, httpServer, lock, logger, shutdownState });
  } catch (err: unknown) {
    shutdownState.shuttingDown = true;
    if (httpServer !== null) await closeHttpServerGracefully(httpServer, config.server.shutdown_grace_ms);
    if (runtime !== null) { await stopRuntimeServices(runtime); runtime.store.close(); }
    lock.release();
    throw err;
  }
}

export async function runServeCli(): Promise<void> {
  const detachEarly = attachPreStartupErrorHandlers(process.env);
  try {
    const running = await startServer();
    if (!isServiceModeEnv(process.env)) process.stdout.write(`orca-board server listening on ${running.baseUrl}${API_PREFIX}\n`);
    attachProcessLifecycleHandlers({
      baseUrl: running.baseUrl, apiPrefix: API_PREFIX, shutdownGraceMs: running.config.server.shutdown_grace_ms,
      logger: running.logger, stop: () => running.stop(),
    });
  } finally {
    detachEarly();
  }
}

function isExecutedDirectly(): boolean {
  const argv1 = process.argv[1];
  if (argv1 === undefined || argv1.length === 0) return false;
  try {
    return realpathSync(resolve(argv1)) === realpathSync(fileURLToPath(import.meta.url));
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") return false;
    throw err;
  }
}

if (isExecutedDirectly()) {
  runServeCli().catch((err: unknown) => {
    const clean = recordStartupFailure(err, process.env);
    if (!isServiceModeEnv(process.env)) process.stderr.write(`${clean}\n`);
    process.exitCode = 1;
  });
}
