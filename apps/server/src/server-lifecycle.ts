import { Server as HttpServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import { createDefaultSanitizerContext, sanitizeLogString, type SanitizerContext } from "./adapters/log-sanitizer.ts";
import { createFileLogger, type ServerLogger } from "./adapters/logger.ts";
import { resolveServerPaths } from "./adapters/paths.ts";
import { acquireNonOwnerEphemeralHandle, assertServerPortNotOwnerCopy, isOwnerCopyLogDirInIsolatedRun } from "./server-owner-copy-guard.ts";
import { collectPrivateNonLoopbackIpv4Addresses, type HostProbeTarget } from "./service/isolation/owner-host-inspector.ts";

export interface CloseHttpOutcome {
  readonly forced: boolean;
}

export interface EphemeralLoopbackProbeServer {
  readonly host: "127.0.0.1";
  readonly port: number;
  readonly ipv6Port: number | null;
  readonly ipv6Available: boolean;
  readonly lanTargets?: readonly HostProbeTarget[];
  hasReceivedLoopbackConnection?(): boolean;
  hasReceivedLanConnection?(): boolean;
  close(): Promise<void>;
}

interface EphemeralTcpHandle { readonly port: number; readonly close: () => Promise<void> }

function listenEphemeralTcpOnce(host: string, onConn: () => void): Promise<EphemeralTcpHandle> {
  return new Promise((resolveProbe, rejectProbe) => {
    const server = createTcpServer((socket) => { onConn(); socket.destroy(); });
    const onError = (err: Error): void => { rejectProbe(err); };
    server.once("error", onError);
    server.listen(host === "::1" ? { host, port: 0, ipv6Only: true } : { host, port: 0 }, () => {
      server.removeListener("error", onError);
      const addr = server.address();
      if (typeof addr !== "object" || addr === null) {
        server.close(() => { rejectProbe(new Error("ephemeral_probe_address_unavailable")); });
        return;
      }
      resolveProbe({
        port: addr.port,
        close: () => new Promise<void>((res) => { server.close(() => { res(); }); }),
      });
    });
  });
}

function listenEphemeralTcp(host: string, onConn: () => void): Promise<EphemeralTcpHandle> {
  return acquireNonOwnerEphemeralHandle(() => listenEphemeralTcpOnce(host, onConn), (h) => h.close());
}

function isBindUnavailableError(err: unknown): boolean {
  return err instanceof Error && "code" in err &&
    (err.code === "EADDRNOTAVAIL" || err.code === "EAFNOSUPPORT" || err.code === "EACCES");
}

async function openLanProbeListeners(
  lanHosts: readonly string[],
  onConn: () => void,
): Promise<{ readonly targets: readonly HostProbeTarget[]; readonly handles: readonly EphemeralTcpHandle[] }> {
  const targets: HostProbeTarget[] = [];
  const handles: EphemeralTcpHandle[] = [];
  for (const host of lanHosts.slice(0, 3)) {
    try {
      const listener = await listenEphemeralTcp(host, onConn);
      handles.push(listener);
      targets.push({ host, port: listener.port });
    } catch (err: unknown) {
      if (!isBindUnavailableError(err)) {
        await Promise.all(handles.map((h) => h.close()));
        throw err;
      }
    }
  }
  return { targets, handles };
}

/**
 * Opens owner-side ephemeral TCP listeners on `127.0.0.1:0`, `[::1]:0`, and every
 * discovered private non-loopback IPv4 interface for ADR 0018 self-checks.
 */
export async function openEphemeralLoopbackProbeServer(
  lanHosts?: readonly string[],
): Promise<EphemeralLoopbackProbeServer> {
  let loopbackConnected = false;
  let lanConnected = false;
  const v4 = await listenEphemeralTcp("127.0.0.1", () => { loopbackConnected = true; });
  let v6: EphemeralTcpHandle | null = null;
  try {
    v6 = await listenEphemeralTcp("::1", () => { loopbackConnected = true; });
  } catch (err: unknown) {
    if (!isBindUnavailableError(err)) { await v4.close(); throw err; }
  }
  const lan = await openLanProbeListeners(lanHosts ?? collectPrivateNonLoopbackIpv4Addresses(), () => {
    lanConnected = true;
  }).catch(async (err: unknown) => {
    await Promise.all([v4.close(), ...(v6 !== null ? [v6.close()] : [])]);
    throw err;
  });
  return {
    host: "127.0.0.1", port: v4.port, ipv6Port: v6?.port ?? null, ipv6Available: v6 !== null,
    lanTargets: lan.targets,
    hasReceivedLoopbackConnection: () => loopbackConnected,
    hasReceivedLanConnection: () => lanConnected,
    close: async () => {
      await Promise.all([v4.close(), ...(v6 !== null ? [v6.close()] : []), ...lan.handles.map((h) => h.close())]);
    },
  };
}

export interface ManagedServerProcess {
  readonly baseUrl: string;
  readonly apiPrefix: string;
  readonly shutdownGraceMs: number;
  readonly logger: ServerLogger;
  stop(): Promise<void>;
}

export interface LifecycleHandlerOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly exitProcess?: (code: number) => void;
  readonly crashExitDelayMs?: number;
}

export function buildServerSanitizerContext(params: {
  readonly homeDir?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly extraSecrets?: readonly string[];
}): SanitizerContext {
  const homeDir = params.homeDir ?? params.env?.["HOME"];
  const secrets: string[] = [];
  const envToken = params.env?.["ORCA_OWNER_TOKEN"]?.trim();
  if (envToken !== undefined && envToken.length > 0) secrets.push(envToken);
  for (const secret of params.extraSecrets ?? []) {
    const trimmed = secret.trim();
    if (trimmed.length > 0 && !secrets.includes(trimmed)) secrets.push(trimmed);
  }
  return createDefaultSanitizerContext({
    ...(homeDir !== undefined && homeDir.length > 0 ? { homeDir } : {}),
    ...(secrets.length > 0 ? { extraSecrets: secrets } : {}),
  });
}

function listenHttpServerOnce(
  fetchHandler: (req: Request) => Response | Promise<Response>,
  host: string,
  port: number,
  isShuttingDown?: () => boolean,
): Promise<{ readonly server: ServerType; readonly boundPort: number; readonly port: number }> {
  return new Promise((resolveListen, rejectListen) => {
    const server = serve({ fetch: fetchHandler, hostname: host, port });
    if (isShuttingDown !== undefined && server instanceof HttpServer) {
      server.on("request", (...args) => {
        args[1].once("finish", () => { if (isShuttingDown()) tryCloseIdleConnections(server); });
      });
    }
    const onError = (err: Error): void => { rejectListen(err); };
    server.once("error", onError);
    server.once("listening", () => {
      server.removeListener("error", onError);
      const addr = server.address();
      const boundPort = typeof addr === "object" && addr !== null ? addr.port : port;
      resolveListen({ server, boundPort, port: boundPort });
    });
  });
}

export async function listenHttpServer(
  fetchHandler: (req: Request) => Response | Promise<Response>,
  host: string,
  port: number,
  isShuttingDown?: () => boolean,
): Promise<{ readonly server: ServerType; readonly boundPort: number }> {
  if (port !== 0) {
    assertServerPortNotOwnerCopy(port);
    return listenHttpServerOnce(fetchHandler, host, port, isShuttingDown);
  }
  return acquireNonOwnerEphemeralHandle(
    () => listenHttpServerOnce(fetchHandler, host, 0, isShuttingDown),
    async (res) => { await closeHttpServerGracefully(res.server, 1_000); },
  );
}

function tryCloseIdleConnections(server: ServerType): void {
  if ("closeIdleConnections" in server && typeof server.closeIdleConnections === "function") server.closeIdleConnections();
}

function tryCloseAllConnections(server: ServerType): void {
  if ("closeAllConnections" in server && typeof server.closeAllConnections === "function") server.closeAllConnections();
}

export function closeHttpServerGracefully(
  server: ServerType,
  graceMs: number,
): Promise<CloseHttpOutcome> {
  return new Promise((resolveClose, rejectClose) => {
    let settled = false;
    let forced = false;
    const timer = setTimeout(() => {
      if (settled) return;
      forced = true;
      tryCloseAllConnections(server);
    }, graceMs);
    timer.unref();

    server.close((err) => {
      settled = true;
      clearTimeout(timer);
      if (err !== undefined) rejectClose(err);
      else resolveClose({ forced });
    });
    tryCloseIdleConnections(server);
  });
}

export function isServiceModeEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return env["ORCA_SERVICE_MODE"] === "1";
}

export function sanitizeCliErrorMessage(
  err: unknown,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const context = buildServerSanitizerContext({ env });
  const raw = err instanceof Error ? err.message : String(err);
  return sanitizeLogString(raw, context);
}

export function recordStartupFailure(
  err: unknown,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const sanitized = sanitizeCliErrorMessage(err, env);
  const paths = resolveServerPaths({ env });
  if (isOwnerCopyLogDirInIsolatedRun(paths.logDir)) return sanitized;
  const logger = createFileLogger({
    logDir: paths.logDir, maxDiagnosticFileBytes: 2_097_152, maxDiagnosticFiles: 5,
    maxOperationFileBytes: 5_242_880, maxOperationFiles: 10, maxUsageFileBytes: 5_242_880, maxUsageFiles: 10,
    ringBufferSize: 50, sanitizerContext: buildServerSanitizerContext({ env }),
  });
  logger.error("server_startup_failed", { error: err });
  return sanitized;
}

export function attachPreStartupErrorHandlers(
  env: Readonly<Record<string, string | undefined>> = process.env,
  exitProcess: (code: number) => void = (code) => { process.exit(code); },
): () => void {
  const serviceMode = isServiceModeEnv(env);
  const handleFatal = (err: unknown): void => {
    const clean = recordStartupFailure(err, env);
    if (!serviceMode) process.stderr.write(`${clean}\n`);
    exitProcess(1);
  };
  process.on("uncaughtException", handleFatal);
  process.on("unhandledRejection", handleFatal);
  return (): void => {
    process.off("uncaughtException", handleFatal);
    process.off("unhandledRejection", handleFatal);
  };
}

export function attachProcessLifecycleHandlers(
  running: ManagedServerProcess,
  options?: LifecycleHandlerOptions,
): () => void {
  const env = options?.env ?? process.env;
  const exitProcess = options?.exitProcess ?? ((code: number) => { process.exit(code); });
  const crashExitDelayMs = options?.crashExitDelayMs ?? running.shutdownGraceMs + 1000;
  const serviceMode = isServiceModeEnv(env);
  let shuttingDown = false;
  let forceExitTimer: NodeJS.Timeout | null = null;

  const armCrashTimer = (): void => {
    forceExitTimer ??= setTimeout(() => { exitProcess(1); }, crashExitDelayMs);
  };
  const detach = (): void => {
    if (forceExitTimer !== null) { clearTimeout(forceExitTimer); forceExitTimer = null; }
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    process.off("uncaughtException", onUncaughtException);
    process.off("unhandledRejection", onUnhandledRejection);
  };
  const beginShutdown = (reason: string, crashTriggered: boolean): void => {
    if (shuttingDown) {
      if (crashTriggered) armCrashTimer();
      return;
    }
    shuttingDown = true;
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    running.logger.operation("server_shutdown_requested", { reason });
    if (crashTriggered) armCrashTimer();
    running.stop().then(
      () => {
        detach();
        if (crashTriggered) exitProcess(1);
        else process.exitCode = 0;
      },
      (err: unknown) => {
        running.logger.error("server_shutdown_failed", { reason, error: err });
        if (!serviceMode) process.stderr.write(`Failed to stop server cleanly: ${sanitizeCliErrorMessage(err, env)}\n`);
        detach();
        exitProcess(1);
      },
    );
  };

  const onSigint = (): void => { beginShutdown("SIGINT", false); };
  const onSigterm = (): void => { beginShutdown("SIGTERM", false); };
  const onUncaughtException = (err: Error): void => {
    running.logger.error("server_uncaught_exception", { error: err });
    beginShutdown("uncaughtException", true);
  };
  const onUnhandledRejection = (reason: unknown): void => {
    running.logger.error("server_unhandled_rejection", { error: reason });
    beginShutdown("unhandledRejection", true);
  };
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigterm);
  process.on("uncaughtException", onUncaughtException);
  process.on("unhandledRejection", onUnhandledRejection);
  return detach;
}
