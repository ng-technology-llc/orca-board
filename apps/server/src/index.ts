import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ServerType } from "@hono/node-server";
import type { MachineCode, ProjectId } from "@orca-board/contract";
import type { AccountPoolQuotaPort } from "./adapters/account-pool-quota.ts";
import { createBoardStaticAssetReader } from "./adapters/board-static.ts";
import { ConfigValidationError, loadServerConfig, type LoadConfigOptions, type ServerConfig } from "./adapters/config.ts";
import type { SessionLocatorPort } from "./adapters/conversation-types.ts";
import { createOwnerCredentialFileStore } from "./adapters/credential-file.ts";
import { createHerdrClient } from "./adapters/herdr-client.ts";
import { createDeniedHerdrDispatch, createHerdrDispatch, type HerdrDispatchPort } from "./adapters/herdr-dispatch.ts";
import type { HerdrClientPort } from "./adapters/herdr-types.ts";
import type { FileSliceReaderPort } from "./adapters/local-file-slice-reader.ts";
import { ServerAlreadyRunningError, acquireExclusiveLock, type ExclusiveFileLock } from "./adapters/lock.ts";
import type { GithubMergeGatePort } from "./adapters/github-merge-adapter.ts";
import { createFileLogger, type ServerLogger } from "./adapters/logger.ts";
import { createProjectResolver, type ProjectResolverPort } from "./adapters/project-resolver.ts";
import { PerMachineSerialQueue } from "./adapters/remote-file-slice-reader.ts";
import { createSessionLocator } from "./adapters/session-locator.ts";
import { createSqliteStoreBundle, type SqliteStoreBundle } from "./adapters/sqlite-store-bundle.ts";
import type { StoragePort } from "./adapters/sqlite-store.ts";
import { API_PREFIX, createHttpApp } from "./api/http-app.ts";
import { createFrontGateRouteHandler } from "./api/front-gate-route.ts";
import { createOwnerLaunchRouteHandler } from "./api/owner-launch-route.ts";
import { createOwnerSendRouteHandler } from "./api/owner-send-route.ts";
import { assembleFastLane, type AssembledFastLane } from "./fast-lane-assembly.ts";
import { assembleFrontGateService, reloadFrontGateOwnerQuotes, type FrontGateOutboundPorts, type FrontGateService, type FrontGateStoragePort } from "./front-gate-assembly.ts";
import { assembleRoleRuntime, type AssembledRoleRuntime } from "./role-runtime-assembly.ts";
import { attachPreStartupErrorHandlers, attachProcessLifecycleHandlers, buildServerSanitizerContext, closeHttpServerGracefully, isServiceModeEnv, listenHttpServer, recordStartupFailure } from "./server-lifecycle.ts";
import { createAgentActionService, type AgentActionService } from "./service/agent-action-service.ts";
import type { AgentLaunchService } from "./service/agent-launch-service.ts";
import { createAuthService, type AuthService } from "./service/auth-service.ts";
import { createBoardService, type BoardService } from "./service/board-service.ts";
import { createConversationService, type ConversationService } from "./service/conversation-service.ts";
import { createBoardEventBus, type BoardEventBus } from "./service/event-bus.ts";
import type { FastLaneRelayService, HubService, TaskAccountingService } from "./service/hub/index.ts";
import type { IsolationCheckerPort, RoleTranscriptSourcePort } from "./service/hub/runtime/index.ts";
import type { OwnerRoleSpawnService } from "./service/owner-role-spawn-service.ts";
import { createOwnerSendService, type OwnerSendService } from "./service/owner-send-service.ts";
import { createQuestionService, type QuestionService } from "./service/question-service.ts";
import { StagedImageStore } from "./service/staged-image-store.ts";

export {
  API_PREFIX, ConfigValidationError, ServerAlreadyRunningError, loadServerConfig,
  type AgentActionService, type AgentLaunchService, type AuthService, type BoardEventBus,
  type BoardService, type ConversationService, type FileSliceReaderPort, type FrontGateOutboundPorts,
  type FrontGateService, type FrontGateStoragePort, type HerdrClientPort, type HerdrDispatchPort, type LoadConfigOptions,
  type OwnerSendService, type ProjectResolverPort, type QuestionService, type ServerConfig,
  type ServerLogger, type SessionLocatorPort, type StoragePort,
};
export * from "./service/hub/index.ts";

export interface StartServerOptions {
  readonly config?: ServerConfig; readonly configOptions?: LoadConfigOptions;
  readonly herdrClient?: HerdrClientPort; readonly herdrDispatch?: HerdrDispatchPort;
  readonly projectResolver?: ProjectResolverPort; readonly sessionLocator?: SessionLocatorPort;
  readonly localFileReader?: FileSliceReaderPort; readonly frontGatePorts?: Partial<FrontGateOutboundPorts>;
  readonly claudeHomeDir?: string; readonly claudeBin?: string; readonly agyBin?: string;
  readonly quotaAdapter?: AccountPoolQuotaPort; readonly isolationChecker?: IsolationCheckerPort;
  readonly transcriptSource?: RoleTranscriptSourcePort; readonly githubMergeGate?: GithubMergeGatePort;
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
  readonly hubService: HubService; readonly fastLaneRelayService: FastLaneRelayService;
  readonly taskAccountingService: TaskAccountingService; readonly store: StoragePort; readonly logger: ServerLogger;
  isShuttingDown(): boolean; stop(): Promise<void>;
}

function resolveEffectiveHomeDir(options?: StartServerOptions): string {
  return options?.configOptions?.homeDir ?? options?.configOptions?.env?.["HOME"] ?? process.env["HOME"] ?? homedir();
}

function createDefaultLogger(config: ServerConfig, options?: StartServerOptions): ServerLogger {
  const homeDir = resolveEffectiveHomeDir(options);
  const extraSecrets = config.ownerTokenOverride !== null ? [config.ownerTokenOverride] : [];
  return createFileLogger({
    logDir: config.paths.logDir,
    maxDiagnosticFileBytes: config.logging.max_diagnostic_file_bytes, maxDiagnosticFiles: config.logging.max_diagnostic_files,
    maxOperationFileBytes: config.logging.max_operation_file_bytes, maxOperationFiles: config.logging.max_operation_files,
    maxUsageFileBytes: config.logging.max_usage_file_bytes, maxUsageFiles: config.logging.max_usage_files,
    ringBufferSize: config.logging.ring_buffer_size,
    sanitizerContext: buildServerSanitizerContext({
      homeDir,
      ...(options?.configOptions?.env !== undefined ? { env: options.configOptions.env } : {}),
      ...(extraSecrets.length > 0 ? { extraSecrets } : {}),
    }),
    ...(options?.now !== undefined ? { now: options.now } : {}),
  });
}

function resolveHerdrEnv(raw: Readonly<Record<string, string | undefined>> | undefined): Readonly<Record<string, string | undefined>> | undefined {
  if (raw === undefined) return undefined;
  return !("PATH" in raw) && process.env["PATH"] !== undefined ? { PATH: process.env["PATH"], ...raw } : raw;
}

interface AssembledRuntime {
  readonly store: StoragePort; readonly hubStateWriter: SqliteStoreBundle["stateWriter"];
  readonly frontGateStore: FrontGateStoragePort; readonly herdrClient: HerdrClientPort;
  readonly remoteQueue: PerMachineSerialQueue; readonly authService: AuthService;
  readonly ownerToken: string; readonly boardService: BoardService;
  readonly conversationService: ConversationService; readonly agentActionService: AgentActionService;
  readonly ownerSendService: OwnerSendService; readonly questionService: QuestionService;
  readonly agentLaunchService: AgentLaunchService; readonly frontGateService: FrontGateService;
  readonly roleRuntimeBundle: AssembledRoleRuntime; readonly fastLaneBundle: AssembledFastLane; readonly boundPortRef: { port: number };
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

function assembleRuntime(config: ServerConfig, logger: ServerLogger, options?: StartServerOptions): AssembledRuntime {
  const nowOpt = options?.now !== undefined ? { now: options.now } : {};
  const homeDir = resolveEffectiveHomeDir(options);
  const { store, stateWriter: hubStateWriter, frontGateStore } = createSqliteStoreBundle({ dbFile: config.paths.dbFile, backupsDir: config.paths.backupsDir, ...nowOpt });
  const authService = createAuthService({ store, logger, credentialFileStore: createOwnerCredentialFileStore(config.paths.credentialsFile), ownerTokenOverride: config.ownerTokenOverride, oneTimeCodeTtlSeconds: config.server.one_time_code_ttl_seconds, ...nowOpt });
  const { herdrClient, herdrDispatch } = resolveHerdrAdapters(config, logger, options);
  const projectResolver = options?.projectResolver ?? createProjectResolver({ herdrClient, cacheTtlMs: config.herdr.project_cache_ttl_ms, remoteExecTimeoutSeconds: config.herdr.remote_exec_timeout_seconds, logger });
  const eventBus = createBoardEventBus({ store, retentionMaxEvents: config.server.sse_retention_max_events, retentionMaxHours: config.server.sse_retention_max_hours, ...nowOpt });
  const boardService = createBoardService({ herdrClient, projectResolver, store, eventBus, logger, activityThrottleMs: config.server.activity_throttle_ms, crashedAgentRetentionHours: config.server.crashed_agent_retention_hours, machinePollIntervalMs: config.herdr.machine_poll_interval_ms, extraKnownCommands: config.agents.known_commands, homeDir, ...nowOpt });
  const remoteQueue = new PerMachineSerialQueue();
  const sessionLocator = options?.sessionLocator ?? createSessionLocator({ herdrClient, remoteQueue, remoteExecTimeoutSeconds: config.herdr.remote_exec_timeout_seconds, ...(options?.claudeHomeDir !== undefined ? { claudeHomeDir: options.claudeHomeDir } : {}) });
  const conversationService = createConversationService({ boardService, herdrClient, store, sessionLocator, logger, remoteQueue, remoteExecTimeoutSeconds: config.herdr.remote_exec_timeout_seconds, ...(options?.localFileReader !== undefined ? { localFileReader: options.localFileReader } : {}), homeDir, ...nowOpt });
  const stagedImages = new StagedImageStore({ herdrClient, logger, ...nowOpt });
  const agentActionService = createAgentActionService({ boardService, herdrClient, logger, stagedImages, ...nowOpt });
  const frontGateService = assembleFrontGateService({ config, frontGateStore, boardService, herdrClient, logger, homeDir, ...(options?.configOptions?.env !== undefined ? { env: options.configOptions.env } : {}), ...(options?.frontGatePorts !== undefined ? { portOverrides: options.frontGatePorts } : {}), ...nowOpt });
  const ownerSendService = createOwnerSendService({ boardService, conversationService, stagedImages, herdrClient, herdrDispatch, logger, remoteQueue, remoteExecTimeoutSeconds: config.herdr.remote_exec_timeout_seconds, onOwnerMessageSent: (text) => { frontGateService.recordOwnerMessage(text); }, ...nowOpt });
  const questionService = createQuestionService({ boardService, conversationService, store, logger, onOwnerMessageSent: (text) => { frontGateService.recordOwnerMessage(text); }, homeDir, ...nowOpt });
  const boundPortRef = { port: config.server.port };
  const roleRuntimeBundle = assembleRoleRuntime({
    staticConfig: config, useStaticConfigOnly: options?.config !== undefined, herdrDispatch, herdrClient, boardService, authService, store, sessionLocator, remoteQueue, logger, homeDir,
    getLocalApiBaseUrl: () => `http://${config.server.host}:${String(boundPortRef.port)}${API_PREFIX}`,
    ...(options?.configOptions !== undefined ? { configOptions: options.configOptions } : {}), ...(options?.localFileReader !== undefined ? { localFileReader: options.localFileReader } : {}),
    ...(options?.quotaAdapter !== undefined ? { quotaAdapter: options.quotaAdapter } : {}), ...(options?.isolationChecker !== undefined ? { isolationChecker: options.isolationChecker } : {}),
    ...(options?.transcriptSource !== undefined ? { transcriptSource: options.transcriptSource } : {}), ...(options?.resolveProjectCwd !== undefined ? { resolveProjectCwd: options.resolveProjectCwd } : {}),
    ...(options?.claudeBin !== undefined ? { claudeBin: options.claudeBin } : {}), ...(options?.agyBin !== undefined ? { agyBin: options.agyBin } : {}), ...nowOpt,
  });
  const fastLaneBundle = assembleFastLane({
    config, loadLiveConfig: roleRuntimeBundle.loadLiveConfig, store, hubStateWriter, frontGateStore, authService, boardService,
    roleRuntime: roleRuntimeBundle.roleRuntime, transcriptSource: roleRuntimeBundle.transcriptSource,
    ...(options?.configOptions?.env !== undefined ? { env: options.configOptions.env } : {}),
    ...(options?.githubMergeGate !== undefined ? { githubMergeGate: options.githubMergeGate } : {}), logger, ...nowOpt,
  });
  return { store, hubStateWriter, frontGateStore, herdrClient, remoteQueue, authService, ownerToken: authService.ensureOwnerToken(), boardService, conversationService, agentActionService, ownerSendService, questionService, agentLaunchService: roleRuntimeBundle.agentLaunchService, frontGateService, roleRuntimeBundle, fastLaneBundle, boundPortRef };
}

async function stopRuntimeServices(runtime: AssembledRuntime): Promise<void> {
  const hubStop = runtime.fastLaneBundle.hubService.stop();
  runtime.roleRuntimeBundle.roleRuntime.close(); runtime.agentLaunchService.close();
  runtime.questionService.close(); runtime.agentActionService.close(); runtime.conversationService.close();
  await runtime.boardService.stop();
  await hubStop;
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
    ownerSendService: params.runtime.ownerSendService,
    questionService: params.runtime.questionService, agentLaunchService: params.runtime.agentLaunchService,
    frontGateService: params.runtime.frontGateService, frontGateStore: params.runtime.frontGateStore,
    ownerRoleSpawnService: params.runtime.roleRuntimeBundle.ownerRoleSpawnService,
    hubService: params.runtime.fastLaneBundle.hubService,
    fastLaneRelayService: params.runtime.fastLaneBundle.fastLaneRelayService,
    taskAccountingService: params.runtime.fastLaneBundle.taskAccountingService,
    store: params.runtime.store, logger: params.logger,
    isShuttingDown(): boolean { return params.shutdownState.shuttingDown; },
    stop(): Promise<void> { stopPromise ??= performStop(); return stopPromise; },
  };
}

const DEFAULT_BOARD_DIST_DIR = resolve(import.meta.dirname, "../../board/dist");

function resolveBoardStaticReader(options?: StartServerOptions) {
  if (options?.boardDistDir !== undefined) {
    const trimmed = options.boardDistDir.trim();
    return trimmed.length > 0 ? (createBoardStaticAssetReader(trimmed) ?? undefined) : undefined;
  }
  const envMap = options?.configOptions?.env ?? process.env;
  const fromEnv = envMap["ORCA_BOARD_DIST_DIR"]?.trim();
  const targetDir = fromEnv !== undefined && fromEnv.length > 0 ? fromEnv : DEFAULT_BOARD_DIST_DIR;
  return createBoardStaticAssetReader(targetDir) ?? undefined;
}

function createDefaultLoggerAndLock(config: ServerConfig, options?: StartServerOptions): { readonly logger: ServerLogger; readonly lock: ExclusiveFileLock } {
  const logger = options?.logger ?? createDefaultLogger(config, options);
  const lock = acquireExclusiveLock({ lockFile: config.paths.lockFile, port: config.server.port, ...(options?.now !== undefined ? { now: options.now } : {}) });
  return { logger, lock };
}

export async function startServer(options?: StartServerOptions): Promise<RunningServer> {
  const config = options?.config ?? loadServerConfig(options?.configOptions);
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
    await runtime.fastLaneBundle.hubService.start();
    const readBoardStaticAsset = resolveBoardStaticReader(options);
    const app = createHttpApp({
      authService: runtime.authService, boardService: runtime.boardService,
      conversationService: runtime.conversationService, agentActionService: runtime.agentActionService,
      questionService: runtime.questionService,
      extraHandlers: [
        createOwnerSendRouteHandler({ authService: runtime.authService, ownerSendService: runtime.ownerSendService, logger }),
        createOwnerLaunchRouteHandler({ authService: runtime.authService, agentLaunchService: runtime.agentLaunchService, logger }),
        createFrontGateRouteHandler({ authService: runtime.authService, frontGateService: runtime.frontGateService, logger }),
        runtime.roleRuntimeBundle.ownerRoleSpawnRoute,
        runtime.fastLaneBundle.workGroupRoute,
      ],
      logger, sseHeartbeatSeconds: config.server.sse_heartbeat_seconds,
      ...(readBoardStaticAsset !== undefined ? { readBoardStaticAsset } : {}),
      isShuttingDown: () => shutdownState.shuttingDown, pid: process.pid, startedAt,
    });
    const listened = await listenHttpServer((req) => app.fetch(req), config.server.host, config.server.port, () => shutdownState.shuttingDown);
    runtime.boundPortRef.port = listened.boundPort;
    httpServer = listened.server;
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
