import {
  chmodSync,
  closeSync,
  fchmodSync,
  mkdirSync,
  openSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { getErrorCode } from "../shared/types.ts";

export const DEFAULT_CACHE_BUSY_TIMEOUT_MS = 60_000;
const RESET_LOCK_FILENAME = ".owner-quote-reset.lock";
const STALE_RESET_LOCK_MS = 120_000;
const LOCK_SPIN_SLEEP_MS = 10;
const SQLITE_ERROR_PRIMARY_CODE = 1;
const SQLITE_CORRUPT_PRIMARY_CODES = new Set([11, 24, 26]);
const SQLITE_SAFE_CODE_NAMES: Readonly<Record<number, string>> = {
  4: "SQLITE_ABORT",
  5: "SQLITE_BUSY",
  6: "SQLITE_LOCKED",
  8: "SQLITE_READONLY",
  10: "SQLITE_IOERR",
  11: "SQLITE_CORRUPT",
  13: "SQLITE_FULL",
  14: "SQLITE_CANTOPEN",
  19: "SQLITE_CONSTRAINT",
  26: "SQLITE_NOTADB",
};
const SLEEP_WAIT_ARRAY = new Int32Array(new SharedArrayBuffer(4));

export type OwnerQuoteCacheErrorCode =
  | "cache_dir_unavailable"
  | "cache_io_error"
  | "transcript_unreadable"
  | "exclude_list_invalid"
  | "exclude_list_unreadable"
  | "invalid_options";

/**
 * Privacy-safe cache error that never embeds filesystem paths or owner text
 * in its message.
 */
export class OwnerQuoteCacheError extends Error {
  readonly code: OwnerQuoteCacheErrorCode;
  readonly fsCode: string | null;

  constructor(code: OwnerQuoteCacheErrorCode, fsCode: string | null = null) {
    super(fsCode !== null ? `${code}:${fsCode}` : code);
    this.name = "OwnerQuoteCacheError";
    this.code = code;
    this.fsCode = fsCode;
  }
}

function readSqlitePrimaryErrorCode(err: unknown): number | null {
  if (!(err instanceof Error) || !("errcode" in err)) return null;
  const raw = err.errcode;
  if (typeof raw !== "number" || !Number.isInteger(raw)) return null;
  return raw & 0xff;
}

export function isSqliteSchemaError(err: unknown): boolean {
  return readSqlitePrimaryErrorCode(err) === SQLITE_ERROR_PRIMARY_CODE;
}

export function isCorruptSqliteError(err: unknown): boolean {
  const primary = readSqlitePrimaryErrorCode(err);
  if (primary !== null) {
    return SQLITE_CORRUPT_PRIMARY_CODES.has(primary);
  }
  if (err instanceof Error) {
    return /database disk image is malformed|file is not a database/iu.test(err.message);
  }
  return false;
}

export function isMissingTranscriptPathError(err: unknown): boolean {
  const code = getErrorCode(err);
  return code === "ENOENT" || code === "ENOTDIR";
}

export function toTranscriptUnreadableError(err: unknown): OwnerQuoteCacheError {
  if (err instanceof OwnerQuoteCacheError) return err;
  return new OwnerQuoteCacheError("transcript_unreadable", getErrorCode(err) ?? null);
}

export function extractSafeCacheErrorCode(err: unknown): string | null {
  const primary = readSqlitePrimaryErrorCode(err);
  if (primary !== null) {
    const mapped = SQLITE_SAFE_CODE_NAMES[primary];
    if (mapped !== undefined) return mapped;
  }
  return getErrorCode(err) ?? null;
}

export function toCacheIoError(err: unknown): OwnerQuoteCacheError {
  if (err instanceof OwnerQuoteCacheError) return err;
  return new OwnerQuoteCacheError("cache_io_error", extractSafeCacheErrorCode(err));
}

export function ensureCacheDirWritable(cacheDir: string): void {
  try {
    const createdRoot = mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    if (!statSync(cacheDir).isDirectory()) {
      throw new OwnerQuoteCacheError("cache_dir_unavailable", "ENOTDIR");
    }
    // Only tighten permissions when we created the cache directory ourselves;
    // never mutate permissions of a pre-existing directory chosen by the caller.
    if (createdRoot !== undefined) {
      chmodSync(cacheDir, 0o700);
    }
  } catch (err: unknown) {
    if (err instanceof OwnerQuoteCacheError) throw err;
    throw new OwnerQuoteCacheError("cache_dir_unavailable", getErrorCode(err) ?? null);
  }
}

export function tightenDbFilePermissions(dbPath: string): void {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    try {
      chmodSync(`${dbPath}${suffix}`, 0o600);
    } catch (err: unknown) {
      if (getErrorCode(err) === "ENOENT") continue;
      if (!(err instanceof Error)) throw err;
      throw new OwnerQuoteCacheError("cache_io_error", getErrorCode(err) ?? null);
    }
  }
}

export function ensureDbFileCreatedPrivate(dbPath: string): void {
  try {
    // Use O_CREAT|O_EXCL so existing files are never opened & closed (which
    // would drop POSIX fcntl advisory locks held by another handle in this process).
    const fd = openSync(dbPath, "wx", 0o600);
    try {
      fchmodSync(fd, 0o600);
    } finally {
      closeSync(fd);
    }
  } catch (err: unknown) {
    if (getErrorCode(err) === "EEXIST") {
      tightenDbFilePermissions(dbPath);
      return;
    }
    if (err instanceof OwnerQuoteCacheError) throw err;
    throw new OwnerQuoteCacheError("cache_io_error", getErrorCode(err) ?? null);
  }
}

export function removeDbFiles(dbPath: string): void {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    try {
      rmSync(`${dbPath}${suffix}`, { force: true });
    } catch (err: unknown) {
      if (!(err instanceof Error)) throw err;
    }
  }
}

function tryClearStaleResetLock(lockPath: string): void {
  try {
    const st = statSync(lockPath);
    if (Date.now() - st.mtimeMs > STALE_RESET_LOCK_MS) {
      rmSync(lockPath, { force: true });
    }
  } catch (err: unknown) {
    if (!(err instanceof Error)) throw err;
  }
}

function releaseResetLock(lockFd: number, lockPath: string): void {
  try {
    closeSync(lockFd);
  } catch (err: unknown) {
    if (!(err instanceof Error)) throw err;
  }
  try {
    rmSync(lockPath, { force: true });
  } catch (err: unknown) {
    if (!(err instanceof Error)) throw err;
  }
}

/**
 * Serializes destructive corrupt-database resets across concurrent processes
 * using an exclusive `0600` lock file that is always unlinked on release.
 */
export function withResetFileLock<T>(
  dbPath: string,
  timeoutMs: number,
  fn: () => T,
  lockFileName: string = RESET_LOCK_FILENAME,
): T {
  const lockPath = join(dirname(dbPath), lockFileName);
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let lockFd: number | null = null;

  while (lockFd === null) {
    try {
      lockFd = openSync(lockPath, "wx", 0o600);
      writeSync(lockFd, `${String(process.pid)}\n`);
    } catch (err: unknown) {
      if (getErrorCode(err) !== "EEXIST") {
        throw new OwnerQuoteCacheError("cache_io_error", getErrorCode(err) ?? null);
      }
      tryClearStaleResetLock(lockPath);
      if (Date.now() >= deadline) {
        throw new OwnerQuoteCacheError("cache_io_error", "SQLITE_BUSY");
      }
      Atomics.wait(SLEEP_WAIT_ARRAY, 0, 0, LOCK_SPIN_SLEEP_MS);
    }
  }

  try {
    return fn();
  } finally {
    releaseResetLock(lockFd, lockPath);
  }
}
