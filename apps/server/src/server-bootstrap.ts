import { resolve } from "node:path";
import { resolveEffectiveHomeDir as resolveHostHomeDir } from "@orca-board/host-runtime";
import {
  createBoardStaticAssetReader,
  type BoardStaticAssetReader,
} from "./adapters/board-static.ts";
import type { LoadConfigOptions, ServerConfig } from "./adapters/config.ts";
import { acquireExclusiveLock, type ExclusiveFileLock } from "./adapters/lock.ts";
import { createFileLogger, type ServerLogger } from "./adapters/logger.ts";
import { buildServerSanitizerContext } from "./server-lifecycle.ts";

const DEFAULT_BOARD_DIST_DIR = resolve(import.meta.dirname, "../../board/dist");

export interface StartupHelperOptions {
  readonly configOptions?: LoadConfigOptions;
  readonly logger?: ServerLogger;
  readonly boardDistDir?: string;
  readonly now?: () => Date;
}

export function resolveEffectiveHomeDir(options?: StartupHelperOptions): string {
  return resolveHostHomeDir(
    options?.configOptions?.env ?? process.env,
    options?.configOptions?.homeDir,
  );
}

export function resolveHerdrEnv(
  raw: Readonly<Record<string, string | undefined>> | undefined,
): Readonly<Record<string, string | undefined>> | undefined {
  if (raw === undefined) return undefined;
  return !("PATH" in raw) && process.env["PATH"] !== undefined
    ? { PATH: process.env["PATH"], ...raw }
    : raw;
}

function createDefaultLogger(
  config: ServerConfig,
  options?: StartupHelperOptions,
): ServerLogger {
  const homeDir = resolveEffectiveHomeDir(options);
  const extraSecrets = config.ownerTokenOverride !== null ? [config.ownerTokenOverride] : [];
  return createFileLogger({
    logDir: config.paths.logDir,
    maxDiagnosticFileBytes: config.logging.max_diagnostic_file_bytes,
    maxDiagnosticFiles: config.logging.max_diagnostic_files,
    maxOperationFileBytes: config.logging.max_operation_file_bytes,
    maxOperationFiles: config.logging.max_operation_files,
    maxUsageFileBytes: config.logging.max_usage_file_bytes,
    maxUsageFiles: config.logging.max_usage_files,
    ringBufferSize: config.logging.ring_buffer_size,
    sanitizerContext: buildServerSanitizerContext({
      homeDir,
      ...(options?.configOptions?.env !== undefined ? { env: options.configOptions.env } : {}),
      ...(extraSecrets.length > 0 ? { extraSecrets } : {}),
    }),
    ...(options?.now !== undefined ? { now: options.now } : {}),
  });
}

export function createDefaultLoggerAndLock(
  config: ServerConfig,
  options?: StartupHelperOptions,
): { readonly logger: ServerLogger; readonly lock: ExclusiveFileLock } {
  const logger = options?.logger ?? createDefaultLogger(config, options);
  const lock = acquireExclusiveLock({
    lockFile: config.paths.lockFile,
    port: config.server.port,
    ...(options?.now !== undefined ? { now: options.now } : {}),
  });
  return { logger, lock };
}

export function resolveBoardStaticReader(
  options?: StartupHelperOptions,
): BoardStaticAssetReader | undefined {
  if (options?.boardDistDir !== undefined) {
    const trimmed = options.boardDistDir.trim();
    return trimmed.length > 0 ? (createBoardStaticAssetReader(trimmed) ?? undefined) : undefined;
  }
  const envMap = options?.configOptions?.env ?? process.env;
  const fromEnv = envMap["ORCA_BOARD_DIST_DIR"]?.trim();
  const targetDir = fromEnv !== undefined && fromEnv.length > 0 ? fromEnv : DEFAULT_BOARD_DIST_DIR;
  return createBoardStaticAssetReader(targetDir) ?? undefined;
}
