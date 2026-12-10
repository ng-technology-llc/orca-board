import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_CACHE_BUSY_TIMEOUT_MS,
  OwnerQuoteCacheError,
  ensureCacheDirWritable,
  ensureDbFileCreatedPrivate,
  extractSafeCacheErrorCode,
  isCorruptSqliteError,
  isSqliteSchemaError,
  removeDbFiles,
  tightenDbFilePermissions,
  withResetFileLock,
  type OwnerQuoteCacheErrorCode,
} from "./quote-cache-lock.ts";
import {
  CACHE_DB_FILENAME,
  computeBloomSha256,
  hasRequiredSchema,
  initializeSchemaInTx,
  parseStoredFileRow,
  readCacheMetaState,
  rebuildAndPersistBloomInTx,
  repairBloomInTxIfNeeded,
  toSafeNumber,
  type CacheStateSnapshot,
  type StoredFileRow,
} from "./quote-cache-schema.ts";
import type { ShingleHashSeed } from "./shingle-hash.ts";

export {
  CACHE_DB_FILENAME,
  OwnerQuoteCacheError,
  computeBloomSha256,
  ensureCacheDirWritable,
  parseStoredFileRow,
  readCacheMetaState,
  rebuildAndPersistBloomInTx,
  tightenDbFilePermissions,
  toSafeNumber,
  type OwnerQuoteCacheErrorCode,
  type StoredFileRow,
};

export interface OpenQuoteCacheOptions {
  readonly busyTimeoutMs?: number;
}

export interface OpenedQuoteCacheDb extends CacheStateSnapshot {
  readonly db: DatabaseSync;
  readonly dbPath: string;
  readonly seed: ShingleHashSeed;
}

function configureConnection(db: DatabaseSync, busyTimeoutMs: number): void {
  const timeout = Math.max(0, Math.trunc(busyTimeoutMs));
  db.exec(`PRAGMA busy_timeout = ${String(timeout)};`);
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec("PRAGMA temp_store = MEMORY;");
  const journalMode = db.prepare("PRAGMA journal_mode").get()?.["journal_mode"];
  if (journalMode !== "delete") {
    db.exec("PRAGMA journal_mode = DELETE;");
  }
}

function listTableNames(db: DatabaseSync): readonly unknown[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((r) => r["name"]);
}

function validateAndRepairInTx(db: DatabaseSync): CacheStateSnapshot | null {
  try {
    const tables = listTableNames(db);
    if (tables.length === 0) {
      return initializeSchemaInTx(db);
    }
    const quick = db.prepare("PRAGMA quick_check").all();
    if (quick.length !== 1 || quick[0]?.["quick_check"] !== "ok") return null;
    if (!hasRequiredSchema(db, tables)) return null;

    const meta = readCacheMetaState(db);
    if (meta === null) return null;

    const badFiles = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM files WHERE size < 0 OR offset < 0 OR offset > size OR head_len < 0 OR role_state NOT IN (0, 1, 2) OR excluded NOT IN (0, 1)",
      )
      .get();
    if (toSafeNumber(badFiles?.["cnt"]) !== 0) return null;

    const bloom = repairBloomInTxIfNeeded(db, meta);
    return {
      seed: meta.seed,
      postingCount: meta.postingCount,
      excludeHashHex: meta.excludeHashHex,
      bloom,
    };
  } catch (err: unknown) {
    if (isSqliteSchemaError(err)) return null;
    throw err;
  }
}

function rollbackQuietly(db: DatabaseSync | undefined, inTx: boolean): void {
  if (!inTx || db === undefined) return;
  try {
    db.exec("ROLLBACK;");
  } catch (err: unknown) {
    if (!(err instanceof Error)) throw err;
  }
}

function closeDbQuietly(db: DatabaseSync | undefined): void {
  if (db === undefined) return;
  try {
    db.close();
  } catch (err: unknown) {
    if (!(err instanceof Error)) throw err;
  }
}

type OpenAttempt =
  | { readonly kind: "ok"; readonly opened: OpenedQuoteCacheDb }
  | { readonly kind: "corrupt" };

function attemptOpenUnderWriteLock(dbPath: string, busyTimeoutMs: number): OpenAttempt {
  let db: DatabaseSync | undefined;
  let inTx = false;
  try {
    ensureDbFileCreatedPrivate(dbPath);
    db = new DatabaseSync(dbPath);
    configureConnection(db, busyTimeoutMs);
    db.exec("BEGIN IMMEDIATE;");
    inTx = true;
    const state = validateAndRepairInTx(db);
    if (state === null) {
      rollbackQuietly(db, inTx);
      inTx = false;
      closeDbQuietly(db);
      return { kind: "corrupt" };
    }
    db.exec("COMMIT;");
    inTx = false;
    tightenDbFilePermissions(dbPath);
    return { kind: "ok", opened: { db, dbPath, ...state } };
  } catch (err: unknown) {
    rollbackQuietly(db, inTx);
    closeDbQuietly(db);
    if (isCorruptSqliteError(err)) return { kind: "corrupt" };
    if (err instanceof OwnerQuoteCacheError) throw err;
    throw new OwnerQuoteCacheError("cache_io_error", extractSafeCacheErrorCode(err));
  }
}

/**
 * Opens an existing valid cache database under a write lock, initializes a new
 * empty database atomically, or resets genuinely corrupted files under an
 * exclusive reset lock. Never treats `SQLITE_BUSY` as corruption.
 */
export function openOrResetQuoteCacheDb(
  dbPath: string,
  options?: OpenQuoteCacheOptions,
): OpenedQuoteCacheDb {
  const busyTimeoutMs = options?.busyTimeoutMs ?? DEFAULT_CACHE_BUSY_TIMEOUT_MS;
  const first = attemptOpenUnderWriteLock(dbPath, busyTimeoutMs);
  if (first.kind === "ok") return first.opened;

  return withResetFileLock(dbPath, busyTimeoutMs, () => {
    const recheck = attemptOpenUnderWriteLock(dbPath, busyTimeoutMs);
    if (recheck.kind === "ok") return recheck.opened;
    removeDbFiles(dbPath);
    const fresh = attemptOpenUnderWriteLock(dbPath, busyTimeoutMs);
    if (fresh.kind === "ok") return fresh.opened;
    throw new OwnerQuoteCacheError("cache_io_error");
  });
}
