import { randomBytes } from "node:crypto";
import {
  closeSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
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

/**
 * Unreadable/0-byte lock files younger than this window are treated as an
 * active startup race rather than a stale file, preventing lock stealing.
 */
const CORRUPT_LOCK_GRACE_MS = 5000;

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
    if (isErrorCode(err, "EPERM")) return true;
    if (isErrorCode(err, "ESRCH")) return false;
    throw err;
  }
}

type ReadLockOutcome =
  | { readonly ok: true; readonly metadata: LockMetadata }
  | { readonly ok: false; readonly missing: boolean; readonly ageMs: number; readonly reason: string };

function readLockMetadata(lockFile: string, nowMs: number): ReadLockOutcome {
  try {
    const raw = readFileSync(lockFile, "utf8");
    return { ok: true, metadata: parseJson(raw, LockMetadataSchema) };
  } catch (err: unknown) {
    if (isErrorCode(err, "ENOENT")) {
      return { ok: false, missing: true, ageMs: Number.POSITIVE_INFINITY, reason: "ENOENT" };
    }
    const ageMs = readFileAgeMs(lockFile, nowMs);
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, missing: false, ageMs, reason };
  }
}

function readFileAgeMs(filePath: string, nowMs: number): number {
  try {
    return Math.max(0, nowMs - statSync(filePath).mtimeMs);
  } catch (err: unknown) {
    if (isErrorCode(err, "ENOENT")) return Number.POSITIVE_INFINITY;
    throw err;
  }
}

function tryRemoveFile(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch (err: unknown) {
    if (!isErrorCode(err, "ENOENT")) throw err;
  }
}

type AtomicLinkOutcome =
  | { readonly created: true }
  | { readonly created: false; readonly code: "EEXIST" };

/**
 * Writes full metadata to a unique sibling temp file first, then atomically
 * links it into `lockFile`. Eliminates the 0-byte race window between open and write.
 */
function tryCreateLockFileAtomically(
  lockFile: string,
  metadata: LockMetadata,
): AtomicLinkOutcome {
  const nonce = randomBytes(6).toString("hex");
  const tmpPath = `${lockFile}.${String(metadata.pid)}.${nonce}.tmp`;
  let fd: number | null = null;
  try {
    fd = openSync(tmpPath, "wx", 0o600);
    writeFileSync(fd, `${JSON.stringify(metadata)}\n`, "utf8");
    closeSync(fd);
    fd = null;
    linkSync(tmpPath, lockFile);
    return { created: true };
  } catch (err: unknown) {
    if (isErrorCode(err, "EEXIST")) {
      return { created: false, code: "EEXIST" };
    }
    throw err;
  } finally {
    if (fd !== null) closeSync(fd);
    tryRemoveFile(tmpPath);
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
    const created = tryCreateLockFileAtomically(options.lockFile, metadata);
    if (created.created) {
      let released = false;
      return {
        lockFile: options.lockFile,
        metadata,
        release(): void {
          if (released) return;
          released = true;
          const current = readLockMetadata(options.lockFile, now().getTime());
          if (current.ok && current.metadata.pid === pid) {
            tryRemoveFile(options.lockFile);
          }
        },
      };
    }

    const existing = readLockMetadata(options.lockFile, now().getTime());
    if (existing.ok && isPidAlive(existing.metadata.pid)) {
      throw new ServerAlreadyRunningError(options.lockFile, existing.metadata.pid);
    }
    if (!existing.ok && !existing.missing && existing.ageMs < CORRUPT_LOCK_GRACE_MS) {
      throw new ServerAlreadyRunningError(options.lockFile, null);
    }
    if (!existing.ok && existing.missing) {
      continue;
    }
    tryRemoveFile(options.lockFile);
  }

  const finalHolder = readLockMetadata(options.lockFile, now().getTime());
  throw new ServerAlreadyRunningError(
    options.lockFile,
    finalHolder.ok ? finalHolder.metadata.pid : null,
  );
}
