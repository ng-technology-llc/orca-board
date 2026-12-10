import { createHash } from "node:crypto";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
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
  SHINGLE_HASH_KEY_BYTES,
  bloomAddHash,
  computeTargetBloomBytes,
  createShingleHashSeed,
  generateShingleHashKey,
  isValidBloomByteLength,
  type ShingleHashSeed,
} from "./shingle-hash.ts";

export {
  OwnerQuoteCacheError,
  ensureCacheDirWritable,
  tightenDbFilePermissions,
  type OwnerQuoteCacheErrorCode,
};

export const CACHE_DB_FILENAME = "owner-quote.sqlite";
const CACHE_SCHEMA_VERSION = "1";
const BLOOM_SHA256_BYTES = 32;
const REQUIRED_TABLE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  meta: ["key", "value"],
  files: ["file_id", "path_hash", "format", "dev", "ino", "size", "mtime_ns", "offset", "head_len", "head_hash"],
  docs: ["doc_id", "file_id"],
  postings: ["hash", "pass", "doc_id", "pos"],
};

export interface OpenQuoteCacheOptions {
  readonly busyTimeoutMs?: number;
}

export interface StoredFileRow {
  readonly fileId: number;
  readonly pathHashHex: string;
  readonly format: number;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly size: number;
  readonly mtimeNs: bigint;
  readonly offset: number;
  readonly headLen: number;
  readonly headHash: Buffer;
}

export interface LoadedCacheMetaState {
  readonly seed: ShingleHashSeed;
  readonly postingCount: number;
  readonly bloom: Uint8Array | null;
  readonly bloomCorrupt: boolean;
}

export interface OpenedQuoteCacheDb {
  readonly db: DatabaseSync;
  readonly dbPath: string;
  readonly seed: ShingleHashSeed;
  readonly postingCount: number;
  readonly bloom: Uint8Array | null;
}

const SCHEMA_SQL = [
  "CREATE TABLE meta (key TEXT PRIMARY KEY, value BLOB NOT NULL) WITHOUT ROWID;",
  "CREATE TABLE files (file_id INTEGER PRIMARY KEY AUTOINCREMENT, path_hash BLOB NOT NULL UNIQUE, format INTEGER NOT NULL, dev INTEGER NOT NULL, ino INTEGER NOT NULL, size INTEGER NOT NULL, mtime_ns INTEGER NOT NULL, offset INTEGER NOT NULL, head_len INTEGER NOT NULL, head_hash BLOB NOT NULL);",
  "CREATE TABLE docs (doc_id INTEGER PRIMARY KEY AUTOINCREMENT, file_id INTEGER NOT NULL);",
  "CREATE INDEX idx_docs_file_id ON docs (file_id);",
  "CREATE TABLE postings (hash INTEGER NOT NULL, pass INTEGER NOT NULL, doc_id INTEGER NOT NULL, pos INTEGER NOT NULL, PRIMARY KEY (hash, pass, doc_id, pos)) WITHOUT ROWID;",
].join("\n");

function toBuffer(val: SQLOutputValue | undefined): Buffer | null {
  return val instanceof Uint8Array ? Buffer.from(val.buffer, val.byteOffset, val.byteLength) : null;
}

export function toSafeNumber(val: SQLOutputValue | undefined): number | null {
  if (typeof val === "number" && Number.isSafeInteger(val)) return val;
  if (typeof val === "bigint") {
    const n = Number(val);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

function toBigIntVal(val: SQLOutputValue | undefined): bigint | null {
  if (typeof val === "bigint") return val;
  return typeof val === "number" && Number.isSafeInteger(val) ? BigInt(val) : null;
}

function parseNonNegIntMeta(buf: Buffer | null): number | null {
  if (buf === null) return null;
  const text = buf.toString("utf8");
  if (!/^[0-9]+$/u.test(text)) return null;
  const n = Number.parseInt(text, 10);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export function computeBloomSha256(bloom: Uint8Array): Buffer {
  return createHash("sha256").update(bloom).digest();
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

function readBloomState(db: DatabaseSync): { readonly bloom: Uint8Array | null; readonly bloomCorrupt: boolean } {
  const getMeta = db.prepare("SELECT value FROM meta WHERE key = ?");
  const bloomRow = getMeta.get("bloom");
  const shaRow = getMeta.get("bloom_sha256");
  if (bloomRow === undefined) return { bloom: null, bloomCorrupt: shaRow !== undefined };
  const bloomBuf = toBuffer(bloomRow["value"]);
  const shaBuf = toBuffer(shaRow?.["value"]);
  const valid =
    bloomBuf !== null &&
    shaBuf !== null &&
    shaBuf.byteLength === BLOOM_SHA256_BYTES &&
    isValidBloomByteLength(bloomBuf.byteLength) &&
    computeBloomSha256(bloomBuf).equals(shaBuf);
  return valid ? { bloom: new Uint8Array(bloomBuf), bloomCorrupt: false } : { bloom: null, bloomCorrupt: true };
}

export function readCacheMetaState(db: DatabaseSync): LoadedCacheMetaState | null {
  const getMeta = db.prepare("SELECT value FROM meta WHERE key = ?");
  const versionBuf = toBuffer(getMeta.get("schema_version")?.["value"]);
  if (versionBuf === null || versionBuf.toString("utf8") !== CACHE_SCHEMA_VERSION) return null;
  const keyBuf = toBuffer(getMeta.get("hash_key")?.["value"]);
  if (keyBuf === null || keyBuf.byteLength !== SHINGLE_HASH_KEY_BYTES) return null;
  const postingCount = parseNonNegIntMeta(toBuffer(getMeta.get("posting_count")?.["value"]));
  if (postingCount === null) return null;
  const { bloom, bloomCorrupt } = readBloomState(db);
  return { seed: createShingleHashSeed(keyBuf), postingCount, bloom, bloomCorrupt };
}

/**
 * Rebuilds the Bloom filter via streaming row iteration (O(1) JS memory)
 * and persists both the Bloom bytes and their SHA-256 checksum.
 */
export function rebuildAndPersistBloomInTx(db: DatabaseSync, targetBytes: number): Uint8Array {
  const rebuilt = new Uint8Array(targetBytes);
  const stmt = db.prepare("SELECT DISTINCT hash FROM postings");
  stmt.setReadBigInts(true);
  for (const row of stmt.iterate()) {
    const hash = row["hash"];
    if (typeof hash === "bigint") bloomAddHash(rebuilt, hash);
  }
  const putMeta = db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  putMeta.run("bloom", rebuilt);
  putMeta.run("bloom_sha256", computeBloomSha256(rebuilt));
  return rebuilt;
}

function repairBloomInTxIfNeeded(db: DatabaseSync, meta: LoadedCacheMetaState): Uint8Array | null {
  if (!meta.bloomCorrupt) return meta.bloom;
  const targetBytes = computeTargetBloomBytes(meta.postingCount);
  if (targetBytes === 0) {
    db.prepare("DELETE FROM meta WHERE key IN ('bloom', 'bloom_sha256')").run();
    return null;
  }
  return rebuildAndPersistBloomInTx(db, targetBytes);
}

function initializeSchemaInTx(db: DatabaseSync): Omit<OpenedQuoteCacheDb, "db" | "dbPath"> {
  const hashKey = generateShingleHashKey();
  db.exec(SCHEMA_SQL);
  const putMeta = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
  putMeta.run("schema_version", Buffer.from(CACHE_SCHEMA_VERSION, "utf8"));
  putMeta.run("hash_key", hashKey);
  putMeta.run("posting_count", Buffer.from("0", "utf8"));
  return { seed: createShingleHashSeed(hashKey), postingCount: 0, bloom: null };
}

function hasRequiredSchema(db: DatabaseSync, tables: readonly unknown[]): boolean {
  for (const [tableName, expectedCols] of Object.entries(REQUIRED_TABLE_COLUMNS)) {
    if (!tables.includes(tableName)) return false;
    const actualCols = new Set(
      db.prepare(`PRAGMA table_info(${tableName})`).all().map((row) => row["name"]),
    );
    if (!expectedCols.every((col) => actualCols.has(col))) return false;
  }
  return true;
}

function validateAndRepairInTx(
  db: DatabaseSync,
): Omit<OpenedQuoteCacheDb, "db" | "dbPath"> | null {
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
        "SELECT COUNT(*) AS cnt FROM files WHERE size < 0 OR offset < 0 OR offset > size OR head_len < 0",
      )
      .get();
    if (toSafeNumber(badFiles?.["cnt"]) !== 0) return null;

    const bloom = repairBloomInTxIfNeeded(db, meta);
    return { seed: meta.seed, postingCount: meta.postingCount, bloom };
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

export function parseStoredFileRow(row: Record<string, SQLOutputValue>): StoredFileRow | null {
  const fileId = toSafeNumber(row["file_id"]);
  const pathHash = toBuffer(row["path_hash"]);
  const format = toSafeNumber(row["format"]);
  const dev = toBigIntVal(row["dev"]);
  const ino = toBigIntVal(row["ino"]);
  const size = toSafeNumber(row["size"]);
  const mtimeNs = toBigIntVal(row["mtime_ns"]);
  const offset = toSafeNumber(row["offset"]);
  const headLen = toSafeNumber(row["head_len"]);
  const headHash = toBuffer(row["head_hash"]);
  if (
    fileId === null || pathHash === null || format === null ||
    dev === null || ino === null || size === null ||
    mtimeNs === null || offset === null || headLen === null || headHash === null
  ) {
    return null;
  }
  return {
    fileId, pathHashHex: pathHash.toString("hex"), format,
    dev, ino, size, mtimeNs, offset, headLen, headHash,
  };
}
