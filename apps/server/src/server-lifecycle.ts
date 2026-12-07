import { Server as HttpServer } from "node:http";
import { serve, type ServerType } from "@hono/node-server";
import {
  createDefaultSanitizerContext,
  sanitizeLogString,
} from "./adapters/log-sanitizer.ts";
import { createFileLogger, type ServerLogger } from "./adapters/logger.ts";
import { resolveServerPaths } from "./adapters/paths.ts";

export interface CloseHttpOutcome {
  readonly forced: boolean;
}

export interface ManagedServerProcess {
  readonly baseUrl: string;
  readonly apiPrefix: string;
  readonly shutdownGraceMs: number;
  readonly logger: ServerLogger;
  stop(): Promise<void>;
}

export function listenHttpServer(
  fetchHandler: (req: Request) => Response | Promise<Response>,
  host: string,
  port: number,
  isShuttingDown?: () => boolean,
): Promise<{ readonly server: ServerType; readonly boundPort: number }> {
  return new Promise((resolveListen, rejectListen) => {
    const server = serve({ fetch: fetchHandler, hostname: host, port });
    if (isShuttingDown !== undefined && server instanceof HttpServer) {
      server.on("request", (...args) => {
        args[1].once("finish", () => {
          if (isShuttingDown()) {
            tryCloseIdleConnections(server);
          }
        });
      });
    }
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

function tryCloseIdleConnections(server: ServerType): void {
  if (
    "closeIdleConnections" in server &&
    typeof server.closeIdleConnections === "function"
  ) {
    server.closeIdleConnections();
  }
}

function tryCloseAllConnections(server: ServerType): void {
  if (
    "closeAllConnections" in server &&
    typeof server.closeAllConnections === "function"
  ) {
    server.closeAllConnections();
  }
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
      if (err !== undefined) {
        rejectClose(err);
      } else {
        resolveClose({ forced });
      }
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
  const homeDir = env["HOME"];
  const context = createDefaultSanitizerContext(
    homeDir !== undefined && homeDir.length > 0 ? { homeDir } : undefined,
  );
  const raw = err instanceof Error ? err.message : String(err);
  return sanitizeLogString(raw, context);
}

export function recordStartupFailure(
  err: unknown,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const sanitized = sanitizeCliErrorMessage(err, env);
  const paths = resolveServerPaths({ env });
  const homeDir = env["HOME"];
  const logger = createFileLogger({
    logDir: paths.logDir,
    maxDiagnosticFileBytes: 2_097_152,
    maxDiagnosticFiles: 5,
    maxOperationFileBytes: 5_242_880,
    maxOperationFiles: 10,
    maxUsageFileBytes: 5_242_880,
    maxUsageFiles: 10,
    ringBufferSize: 50,
    sanitizerContext: createDefaultSanitizerContext(
      homeDir !== undefined && homeDir.length > 0 ? { homeDir } : undefined,
    ),
  });
  logger.error("server_startup_failed", { error: err });
  return sanitized;
}

export function attachProcessLifecycleHandlers(
  running: ManagedServerProcess,
  env: Readonly<Record<string, string | undefined>> = process.env,
): () => void {
  const serviceMode = isServiceModeEnv(env);
  let shuttingDown = false;

  const detach = (): void => {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    process.off("uncaughtException", onUncaughtException);
    process.off("unhandledRejection", onUnhandledRejection);
  };

  const beginShutdown = (reason: string, exitCodeOnClean: number): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    detach();
    running.logger.operation("server_shutdown_requested", { reason });
    running.stop().then(
      () => {
        process.exitCode = exitCodeOnClean;
      },
      (err: unknown) => {
        running.logger.error("server_shutdown_failed", { reason, error: err });
        if (!serviceMode) {
          const clean = sanitizeCliErrorMessage(err, env);
          process.stderr.write(`Failed to stop server cleanly: ${clean}\n`);
        }
        process.exitCode = 1;
      },
    );
  };

  const onSigint = (): void => {
    beginShutdown("SIGINT", 0);
  };
  const onSigterm = (): void => {
    beginShutdown("SIGTERM", 0);
  };
  const onUncaughtException = (err: Error): void => {
    running.logger.error("server_uncaught_exception", { error: err });
    beginShutdown("uncaughtException", 1);
  };
  const onUnhandledRejection = (reason: unknown): void => {
    running.logger.error("server_unhandled_rejection", { error: reason });
    beginShutdown("unhandledRejection", 1);
  };

  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);
  process.once("uncaughtException", onUncaughtException);
  process.once("unhandledRejection", onUnhandledRejection);

  return detach;
}
