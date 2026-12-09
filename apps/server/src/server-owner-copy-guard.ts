import {
  OwnerCopyCollisionError,
  assertNotOwnerCopyInIsolatedRun,
  findOwnerCopyCollisions,
  isIsolatedRun,
} from "@orca-board/host-runtime";
import type { LoadConfigOptions } from "./adapters/config.ts";
import { resolveServerPaths, type ResolvedServerPaths } from "./adapters/paths.ts";

const MAX_EPHEMERAL_PORT_RETRIES = 8;

export function assertServerRuntimeNotOwnerCopy(
  paths: ResolvedServerPaths,
  port?: number,
): void {
  assertNotOwnerCopyInIsolatedRun({
    dirs: [paths.configDir, paths.dataDir, paths.stateDir, paths.logDir],
    files: [paths.configFile, paths.credentialsFile, paths.dbFile, paths.lockFile],
    ...(port !== undefined ? { ports: [port] } : {}),
  });
}

export function assertServerStartupEnvNotOwnerCopy(
  configOptions?: LoadConfigOptions,
): void {
  const prePaths = resolveServerPaths({
    env: configOptions?.env ?? process.env,
    ...(configOptions?.homeDir !== undefined ? { homeDir: configOptions.homeDir } : {}),
  });
  assertServerRuntimeNotOwnerCopy(prePaths);
}

export function assertServerPortNotOwnerCopy(port: number): void {
  assertNotOwnerCopyInIsolatedRun({ ports: [port] });
}

export function isOwnerCopyLogDirInIsolatedRun(logDir: string): boolean {
  return isIsolatedRun() && findOwnerCopyCollisions({ dirs: [logDir] }).length > 0;
}

export async function acquireNonOwnerEphemeralHandle<T extends { readonly port: number }>(
  acquire: () => Promise<T>,
  release: (handle: T) => Promise<void>,
): Promise<T> {
  for (let attempt = 0; attempt < MAX_EPHEMERAL_PORT_RETRIES; attempt += 1) {
    const handle = await acquire();
    if (!isIsolatedRun()) {
      return handle;
    }
    const collisions = findOwnerCopyCollisions({ ports: [handle.port] });
    if (collisions.length === 0) {
      return handle;
    }
    await release(handle);
    if (attempt + 1 >= MAX_EPHEMERAL_PORT_RETRIES) {
      throw new OwnerCopyCollisionError(collisions);
    }
  }
  throw new Error("ephemeral_port_unavailable");
}
