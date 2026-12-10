import { mkdirSync, rmSync, statSync } from "node:fs";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import {
  SHINGLE_HASH_KEY_BYTES,
  createShingleHashSeed,
  generateShingleHashKey,
  isValidBloomByteLength,
  type ShingleHashSeed,
} from "./shingle-hash.ts";
import { getErrorCode } from "../shared/types.ts";

export const CACHE_DB_FILENAME = "owner-quote.sqlite";
const CACHE_SCHEMA_VERSION = "1";
const REQUIRED_TABLES = ["meta", "files", "docs", "postings"] as const;

export type OwnerQuoteCacheErrorCode =
  | "cache_dir_unavailable"
  | "cache_io_error"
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

export interface OpenedQuoteCacheDb {
  readonly db: DatabaseSync;
  readonly seed: ShingleHashSeed;
  readonly postingCount: number;
  readonly bloom: Uint8Array | null;
}

const SCHEMA_SQL = `
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value BLOB NOT NULL
) WITHOUT ROWID;

CREATE TABLE files (
  file_id INTEGER PRIMARY KEY AUTOINCREMENT,
  path_hash BLOB NOT NULL UNIQUE,
  format INTEGER NOT NULL,
  dev INTEGER NOT NULL,
  ino INTEGER NOT NULL,
  size INTEGER NOT NULL,
  mtime_ns INTEGER NOT NULL,
  offset INTEGER NOT NULL,
  head_len INTEGER NOT NULL,
  head_hash BLOB NOT NULL
);

CREATE TABLE docs (
  doc_id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id INTEGER NOT NULL
);

CREATE INDEX idx_docs_file_id ON docs (file_id);

CREATE TABLE postings (
  hash INTEGER NOT NULL,
  pass INTEGER NOT NULL,
  doc_id INTEGER NOT NULL,
  pos INTEGER NOT NULL,
  PRIMARY KEY (hash, pass, doc_id, pos)
) WITHOUT ROWID;
`;

function toBuffer(val: SQLOutputValue | undefined): Buffer | null {
  if (val instanceof Uint8Array) {
    return Buffer.from(val.buffer, val.byteOffset, val.byteLength);
  }
  return null;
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
  if (typeof val === "number" && Number.isSafeInteger(val)) return BigInt(val);
  return null;
}

function parseNonNegIntMeta(buf: Buffer | null): number | null {
  if (buf === null) return null;
  const text = buf.toString("utf8");
  if (!/^[0-9]+$/u.test(text)) return null;
  const n = Number.parseInt(text, 10);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function removeDbFiles(dbPath: string): void {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    try {
      rmSync(`${dbPath}${suffix}`, { force: true });
    } catch (err: unknown) {
      if (!(err instanceof Error)) throw err;
    }
  }
}

export function ensureCacheDirWritable(cacheDir: string): void {
  try {
    mkdirSync(cacheDir, { recursive: true });
    if (!statSync(cacheDir).isDirectory()) {
      throw new OwnerQuoteCacheError("cache_dir_unavailable", "ENOTDIR");
    }
  } catch (err: unknown) {
    if (err instanceof OwnerQuoteCacheError) throw err;
    throw new OwnerQuoteCacheError("cache_dir_unavailable", getErrorCode(err) ?? null);
  }
}

function configureConnection(db: DatabaseSync): void {
  db.exec("PRAGMA journal_mode = DELETE;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA temp_store = MEMORY;");
}

function hasRequiredTables(db: DatabaseSync): boolean {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((r) => r["name"]);
  return REQUIRED_TABLES.every((name) => tables.includes(name));
}

function validateExistingDb(db: DatabaseSync): Omit<OpenedQuoteCacheDb, "db"> | null {
  const quick = db.prepare("PRAGMA quick_check").all();
  if (quick.length !== 1 || quick[0]?.["quick_check"] !== "ok") return null;
  if (!hasRequiredTables(db)) return null;

  const getMeta = db.prepare("SELECT value FROM meta WHERE key = ?");
  const versionBuf = toBuffer(getMeta.get("schema_version")?.["value"]);
  if (versionBuf === null || versionBuf.toString("utf8") !== CACHE_SCHEMA_VERSION) {
    return null;
  }
  const keyBuf = toBuffer(getMeta.get("hash_key")?.["value"]);
  if (keyBuf === null || keyBuf.byteLength !== SHINGLE_HASH_KEY_BYTES) return null;

  const postingCount = parseNonNegIntMeta(toBuffer(getMeta.get("posting_count")?.["value"]));
  if (postingCount === null) return null;

  const bloomRow = getMeta.get("bloom");
  let bloom: Uint8Array | null = null;
  if (bloomRow !== undefined) {
    const bloomBuf = toBuffer(bloomRow["value"]);
    if (bloomBuf === null || !isValidBloomByteLength(bloomBuf.byteLength)) return null;
    bloom = new Uint8Array(bloomBuf);
  }

  const badFiles = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM files WHERE size < 0 OR offset < 0 OR offset > size OR head_len < 0",
    )
    .get();
  if (toSafeNumber(badFiles?.["cnt"]) !== 0) return null;

  return { seed: createShingleHashSeed(keyBuf), postingCount, bloom };
}

function tryOpenValidExisting(dbPath: string): OpenedQuoteCacheDb | null {
  try {
    if (!statSync(dbPath).isFile()) return null;
  } catch (err: unknown) {
    if (!(err instanceof Error)) throw err;
    return null;
  }

  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath);
    configureConnection(db);
    const validated = validateExistingDb(db);
    if (validated !== null) return { db, ...validated };
    db.close();
    return null;
  } catch (err: unknown) {
    if (!(err instanceof Error)) throw err;
    closeDbQuietly(db);
    return null;
  }
}

function closeDbQuietly(db: DatabaseSync | undefined): void {
  if (db === undefined) return;
  try {
    db.close();
  } catch (closeErr: unknown) {
    if (!(closeErr instanceof Error)) throw closeErr;
  }
}

function initializeFreshDb(dbPath: string): OpenedQuoteCacheDb {
  removeDbFiles(dbPath);
  const db = new DatabaseSync(dbPath);
  configureConnection(db);
  const hashKey = generateShingleHashKey();
  db.exec("BEGIN IMMEDIATE;");
  try {
    db.exec(SCHEMA_SQL);
    const putMeta = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
    putMeta.run("schema_version", Buffer.from(CACHE_SCHEMA_VERSION, "utf8"));
    putMeta.run("hash_key", hashKey);
    putMeta.run("posting_count", Buffer.from("0", "utf8"));
    db.exec("COMMIT;");
  } catch (err: unknown) {
    db.exec("ROLLBACK;");
    db.close();
    throw err;
  }
  return { db, seed: createShingleHashSeed(hashKey), postingCount: 0, bloom: null };
}

/**
 * Opens an existing valid cache database or cleanly resets and initializes a
 * fresh one if the file is missing, truncated, or corrupted.
 */
export function openOrResetQuoteCacheDb(dbPath: string): OpenedQuoteCacheDb {
  try {
    return tryOpenValidExisting(dbPath) ?? initializeFreshDb(dbPath);
  } catch (err: unknown) {
    if (err instanceof OwnerQuoteCacheError) throw err;
    throw new OwnerQuoteCacheError("cache_io_error", getErrorCode(err) ?? null);
  }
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
    fileId,
    pathHashHex: pathHash.toString("hex"),
    format,
    dev,
    ino,
    size,
    mtimeNs,
    offset,
    headLen,
    headHash,
  };
}
