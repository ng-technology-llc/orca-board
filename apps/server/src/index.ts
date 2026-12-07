import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve, type ServerType } from "@hono/node-server";
import { createBoardStaticAssetReader } from "./adapters/board-static.ts";
import { ConfigValidationError, loadServerConfig, type LoadConfigOptions, type ServerConfig } from "./adapters/config.ts";
import { createOwnerCredentialFileStore } from "./adapters/credential-file.ts";
import { createHerdrClient } from "./adapters/herdr-client.ts";
import type { HerdrClientPort } from "./adapters/herdr-types.ts";
import { ServerAlreadyRunningError, acquireExclusiveLock, type ExclusiveFileLock } from "./adapters/lock.ts";
import { createDefaultSanitizerContext } from "./adapters/log-sanitizer.ts";
import { createFileLogger, type ServerLogger } from "./adapters/logger.ts";
import { createProjectResolver, type ProjectResolverPort } from "./adapters/project-resolver.ts";
import { createSqliteStore, type StoragePort } from "./adapters/sqlite-store.ts";
import { API_PREFIX, createHttpApp } from "./api/http-app.ts";
import { createAuthService, type AuthService } from "./service/auth-service.ts";
import { createBoardService, type BoardService } from "./service/board-service.ts";
import { createBoardEventBus, type BoardEventBus } from "./service/event-bus.ts";

export {
  API_PREFIX,
  ConfigValidationError,
  ServerAlreadyRunningError,
  loadServerConfig,
  type AuthService,
  type BoardEventBus,
  type BoardService,
  type HerdrClientPort,
  type LoadConfigOptions,
  type ProjectResolverPort,
  type ServerConfig,
  type ServerLogger,
  type StoragePort,
};

export interface StartServerOptions {
  readonly config?: ServerConfig;
  readonly configOptions?: LoadConfigOptions;
  readonly herdrClient?: HerdrClientPort;
  readonly projectResolver?: ProjectResolverPort;
  readonly logger?: ServerLogger;
  readonly boardDistDir?: string;
  readonly now?: () => Date;
}

export interface RunningServer {
  readonly config: ServerConfig;
  readonly host: string;
  readonly port: number;
  readonly baseUrl: string;
  readonly ownerToken: string;
  readonly authService: AuthService;
  readonly boardService: BoardService;
  readonly store: StoragePort;
  readonly logger: ServerLogger;
  stop(): Promise<void>;
}

function listenHttpServer(
  fetchHandler: (req: Request) => Response | Promise<Response>,
  host: string,
  port: number,
): Promise<{ readonly server: ServerType; readonly boundPort: number }> {
  return new Promise((resolveListen, rejectListen) => {
    const server = serve({ fetch: fetchHandler, hostname: host, port });
    const onError = (err: Error): void => {
      rejectListen(err);
    };
    server.once("error", onError);
    server.once("listening", () => {
      server.removeListener("error", onError);
      const addr = server.address();
      const boundPort =
        typeof addr === "object" && addr !== null ? addr.port : port;
      resolveListen({ server, boundPort });
    });
  });
}

function closeHttpServer(server: ServerType): Promise<void> {
  return new Promise((resolveClose, rejectClose) => {
    server.close((err) => {
      if (err !== undefined) rejectClose(err);
      else resolveClose();
    });
  });
}

function createDefaultLogger(
  config: ServerConfig,
  options?: StartServerOptions,
): ServerLogger {
  const homeDir =
    options?.configOptions?.homeDir ?? options?.configOptions?.env?.["HOME"];
  return createFileLogger({
    logDir: config.paths.logDir,
    maxDiagnosticFileBytes: config.logging.max_diagnostic_file_bytes,
    maxDiagnosticFiles: config.logging.max_diagnostic_files,
    maxOperationFileBytes: config.logging.max_operation_file_bytes,
    maxOperationFiles: config.logging.max_operation_files,
    maxUsageFileBytes: config.logging.max_usage_file_bytes,
    maxUsageFiles: config.logging.max_usage_files,
    ringBufferSize: config.logging.ring_buffer_size,
    sanitizerContext: createDefaultSanitizerContext(
      homeDir !== undefined && homeDir.length > 0 ? { homeDir } : undefined,
    ),
    ...(options?.now !== undefined ? { now: options.now } : {}),
  });
}

interface AssembledRuntime {
  readonly store: StoragePort;
  readonly authService: AuthService;
  readonly ownerToken: string;
  readonly boardService: BoardService;
}

function assembleRuntime(
  config: ServerConfig,
  logger: ServerLogger,
  options?: StartServerOptions,
): AssembledRuntime {
  const nowOpt = options?.now !== undefined ? { now: options.now } : {};
  const store = createSqliteStore({ dbFile: config.paths.dbFile, backupsDir: config.paths.backupsDir, ...nowOpt });
  const authService = createAuthService({
    store,
    logger,
    credentialFileStore: createOwnerCredentialFileStore(config.paths.credentialsFile),
    ownerTokenOverride: config.ownerTokenOverride,
    oneTimeCodeTtlSeconds: config.server.one_time_code_ttl_seconds,
    ...nowOpt,
  });
  const rawHerdrEnv = options?.configOptions?.env;
  const herdrEnv =
    rawHerdrEnv !== undefined
      ? !("PATH" in rawHerdrEnv) && process.env["PATH"] !== undefined
        ? { PATH: process.env["PATH"], ...rawHerdrEnv }
        : rawHerdrEnv
      : undefined;
  const herdrClient =
    options?.herdrClient ??
    createHerdrClient({
      bin: config.herdr.bin,
      ...(herdrEnv !== undefined ? { env: herdrEnv } : {}),
      reconnectInitialMs: config.herdr.reconnect_initial_ms,
      reconnectMaxMs: config.herdr.reconnect_max_ms,
      heartbeatTimeoutMs: config.herdr.heartbeat_timeout_ms,
      logger,
    });
  const projectResolver =
    options?.projectResolver ??
    createProjectResolver({
      herdrClient,
      cacheTtlMs: config.herdr.project_cache_ttl_ms,
      remoteExecTimeoutSeconds: config.herdr.remote_exec_timeout_seconds,
      logger,
    });
  const eventBus = createBoardEventBus({
    store,
    retentionMaxEvents: config.server.sse_retention_max_events,
    retentionMaxHours: config.server.sse_retention_max_hours,
    ...nowOpt,
  });
  const boardService = createBoardService({
    herdrClient,
    projectResolver,
    store,
    eventBus,
    logger,
    activityThrottleMs: config.server.activity_throttle_ms,
    crashedAgentRetentionHours: config.server.crashed_agent_retention_hours,
    machinePollIntervalMs: config.herdr.machine_poll_interval_ms,
    extraKnownCommands: config.agents.known_commands,
    ...nowOpt,
  });
  return { store, authService, ownerToken: authService.ensureOwnerToken(), boardService };
}

function createRunningServerHandle(params: {
  readonly config: ServerConfig;
  readonly boundPort: number;
  readonly runtime: AssembledRuntime;
  readonly httpServer: ServerType;
  readonly lock: ExclusiveFileLock;
  readonly logger: ServerLogger;
}): RunningServer {
  let stopped = false;
  return {
    config: params.config,
    host: params.config.server.host,
    port: params.boundPort,
    baseUrl: `http://${params.config.server.host}:${String(params.boundPort)}`,
    ownerToken: params.runtime.ownerToken,
    authService: params.runtime.authService,
    boardService: params.runtime.boardService,
    store: params.runtime.store,
    logger: params.logger,
    async stop(): Promise<void> {
      if (stopped) return;
      stopped = true;
      await params.runtime.boardService.stop();
      await closeHttpServer(params.httpServer);
      params.runtime.store.close();
      params.lock.release();
      params.logger.operation("server_stopped");
    },
  };
}

const DEFAULT_BOARD_DIST_DIR = resolve(import.meta.dirname, "../../board/dist");

function resolveBoardStaticReader(options?: StartServerOptions) {
  if (options?.boardDistDir !== undefined) {
    const trimmed = options.boardDistDir.trim();
    return trimmed.length > 0
      ? (createBoardStaticAssetReader(trimmed) ?? undefined)
      : undefined;
  }
  const envMap = options?.configOptions?.env ?? process.env;
  const fromEnv = envMap["ORCA_BOARD_DIST_DIR"]?.trim();
  const targetDir =
    fromEnv !== undefined && fromEnv.length > 0 ? fromEnv : DEFAULT_BOARD_DIST_DIR;
  return createBoardStaticAssetReader(targetDir) ?? undefined;
}

export async function startServer(
  options?: StartServerOptions,
): Promise<RunningServer> {
  const config = options?.config ?? loadServerConfig(options?.configOptions);
  const logger = options?.logger ?? createDefaultLogger(config, options);
  const lock: ExclusiveFileLock = acquireExclusiveLock({ lockFile: config.paths.lockFile, port: config.server.port, ...(options?.now !== undefined ? { now: options.now } : {}) });

  let runtime: AssembledRuntime | null = null;
  let httpServer: ServerType | null = null;
  try {
    runtime = assembleRuntime(config, logger, options);
    await runtime.boardService.start();
    const readBoardStaticAsset = resolveBoardStaticReader(options);
    const app = createHttpApp({
      authService: runtime.authService,
      boardService: runtime.boardService,
      logger,
      sseHeartbeatSeconds: config.server.sse_heartbeat_seconds,
      ...(readBoardStaticAsset !== undefined ? { readBoardStaticAsset } : {}),
    });
    const listened = await listenHttpServer((req) => app.fetch(req), config.server.host, config.server.port);
    httpServer = listened.server;
    logger.operation("server_started", { host: config.server.host, port: listened.boundPort, isolated: config.paths.isolated });
    return createRunningServerHandle({ config, boundPort: listened.boundPort, runtime, httpServer, lock, logger });
  } catch (err: unknown) {
    if (httpServer !== null) await closeHttpServer(httpServer);
    if (runtime !== null) {
      await runtime.boardService.stop();
      runtime.store.close();
    }
    lock.release();
    throw err;
  }
}

export async function runServeCli(): Promise<void> {
  const running = await startServer();
  process.stdout.write(
    `orca-board server listening on ${running.baseUrl}${API_PREFIX}\n`,
  );
  let shuttingDown = false;
  const handleSignal = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    void running.stop().then(
      () => {
        process.exitCode = 0;
      },
      (err: unknown) => {
        process.stderr.write(`Failed to stop server cleanly: ${String(err)}\n`);
        process.exitCode = 1;
      },
    );
  };
  process.once("SIGINT", handleSignal);
  process.once("SIGTERM", handleSignal);
}

function isExecutedDirectly(): boolean {
  const argv1 = process.argv[1];
  if (argv1 === undefined || argv1.length === 0) return false;
  try {
    return (
      realpathSync(resolve(argv1)) ===
      realpathSync(fileURLToPath(import.meta.url))
    );
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return false;
    }
    throw err;
  }
}

if (isExecutedDirectly()) {
  void runServeCli().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
