import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { parseJson } from "@orca-board/contract";
import { z } from "zod";

const LockMetadataSchema = z.strictObject({
  pid: z.number().int().min(1),
  port: z.number().int().min(0).max(65535),
  startedAt: z.string().min(1),
});

type LockMetadata = z.infer<typeof LockMetadataSchema>;

export class ServerAlreadyRunningError extends Error {
  readonly holderPid: number | null;
  readonly lockFile: string;

  constructor(lockFile: string, holderPid: number | null) {
    const pidDesc = holderPid !== null ? ` (pid ${String(holderPid)})` : "";
    super(
      `orca-board server is already running${pidDesc}; lock held at ${lockFile}`,
    );
    this.name = "ServerAlreadyRunningError";
    this.holderPid = holderPid;
    this.lockFile = lockFile;
  }
}

export interface ExclusiveFileLock {
  readonly lockFile: string;
  readonly metadata: LockMetadata;
  release(): void;
}

export interface AcquireLockOptions {
  readonly lockFile: string;
  readonly port: number;
  readonly pid?: number;
  readonly now?: () => Date;
  readonly isPidAlive?: (pid: number) => boolean;
}

function isErrorCode(err: unknown, code: string): boolean {
  return err instanceof Error && "code" in err && err.code === code;
}

function defaultIsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    if (isErrorCode(err, "EPERM")) {
      return true;
    }
    if (isErrorCode(err, "ESRCH")) {
      return false;
    }
    throw err;
  }
}

type ReadLockOutcome =
  | { readonly ok: true; readonly metadata: LockMetadata }
  | { readonly ok: false; readonly reason: string };

function readLockMetadata(lockFile: string): ReadLockOutcome {
  try {
    const raw = readFileSync(lockFile, "utf8");
    return { ok: true, metadata: parseJson(raw, LockMetadataSchema) };
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, reason };
  }
}

type CreateLockOutcome =
  | { readonly created: true }
  | { readonly created: false; readonly code: "EEXIST" };

function tryCreateLockFile(
  lockFile: string,
  metadata: LockMetadata,
): CreateLockOutcome {
  let fd: number | null = null;
  try {
    fd = openSync(lockFile, "wx", 0o600);
    writeFileSync(fd, `${JSON.stringify(metadata)}\n`, "utf8");
    return { created: true };
  } catch (err: unknown) {
    if (isErrorCode(err, "EEXIST")) {
      return { created: false, code: "EEXIST" };
    }
    throw err;
  } finally {
    if (fd !== null) {
      closeSync(fd);
    }
  }
}

function tryRemoveStaleLock(lockFile: string): void {
  try {
    unlinkSync(lockFile);
  } catch (err: unknown) {
    if (!isErrorCode(err, "ENOENT")) {
      throw err;
    }
  }
}

export function acquireExclusiveLock(
  options: AcquireLockOptions,
): ExclusiveFileLock {
  const pid = options.pid ?? process.pid;
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
  const now = options.now ?? (() => new Date());
  mkdirSync(dirname(options.lockFile), { recursive: true, mode: 0o700 });

  const metadata: LockMetadata = {
    pid,
    port: options.port,
    startedAt: now().toISOString(),
  };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const created = tryCreateLockFile(options.lockFile, metadata);
    if (created.created) {
      let released = false;
      return {
        lockFile: options.lockFile,
        metadata,
        release(): void {
          if (released) {
            return;
          }
          released = true;
          const current = readLockMetadata(options.lockFile);
          if (current.ok && current.metadata.pid === pid) {
            tryRemoveStaleLock(options.lockFile);
          }
        },
      };
    }

    const existing = readLockMetadata(options.lockFile);
    if (existing.ok && isPidAlive(existing.metadata.pid)) {
      throw new ServerAlreadyRunningError(
        options.lockFile,
        existing.metadata.pid,
      );
    }
    tryRemoveStaleLock(options.lockFile);
  }

  const finalHolder = readLockMetadata(options.lockFile);
  throw new ServerAlreadyRunningError(
    options.lockFile,
    finalHolder.ok ? finalHolder.metadata.pid : null,
  );
}
