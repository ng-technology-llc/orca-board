import { join } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { OwnerQuotePass, ShinglePosting } from "../leak-guard/owner-quote-matcher.ts";
import {
  CACHE_DB_FILENAME,
  OwnerQuoteCacheError,
  computeBloomSha256,
  ensureCacheDirWritable,
  openOrResetQuoteCacheDb,
  parseStoredFileRow,
  readCacheMetaState,
  rebuildAndPersistBloomInTx,
  tightenDbFilePermissions,
  toSafeNumber,
  type OpenQuoteCacheOptions,
  type OpenedQuoteCacheDb,
  type OwnerQuoteCacheErrorCode,
  type StoredFileRow,
} from "./quote-cache-db.ts";
import {
  bloomAddHash,
  bloomMayContainHash,
  computeTargetBloomBytes,
  type ShingleHashSeed,
} from "./shingle-hash.ts";

export {
  OwnerQuoteCacheError,
  type OpenQuoteCacheOptions,
  type OwnerQuoteCacheErrorCode,
  type StoredFileRow,
};

export const PASS_BOTH = 0;
export const PASS_PROSE_ONLY = 1;
export const PASS_RAW_ONLY = 2;

export class QuoteCacheStore {
  seed: ShingleHashSeed;
  excludeHashHex: string;
  private readonly db: DatabaseSync;
  private readonly dbPath: string;
  private readonly stmtInsertDoc: StatementSync;
  private readonly stmtInsertPosting: StatementSync;
  private readonly stmtSelectPostings: StatementSync;
  private readonly stmtPutMeta: StatementSync;
  private postingCount: number;
  private bloom: Uint8Array | null;
  private bloomDirty = false;
  private bloomNeedsRebuild = false;
  private excludeHashDirty = false;
  private inTx = false;

  private constructor(opened: OpenedQuoteCacheDb) {
    this.db = opened.db;
    this.dbPath = opened.dbPath;
    this.seed = opened.seed;
    this.postingCount = opened.postingCount;
    this.excludeHashHex = opened.excludeHashHex;
    this.bloom = opened.bloom;
    this.stmtInsertDoc = this.db.prepare("INSERT INTO docs (file_id, at_ms, has_ts) VALUES (?, ?, ?)");
    this.stmtInsertPosting = this.db.prepare(
      "INSERT OR IGNORE INTO postings (hash, pass, doc_id, pos) VALUES (?, ?, ?, ?)",
    );
    this.stmtSelectPostings = this.db.prepare(
      "SELECT p.pass, p.doc_id, p.pos FROM postings p JOIN docs d ON d.doc_id = p.doc_id WHERE p.hash = ? AND d.at_ms >= ?",
    );
    this.stmtPutMeta = this.db.prepare(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    );
  }

  static open(cacheDir: string, options?: OpenQuoteCacheOptions): QuoteCacheStore {
    ensureCacheDirWritable(cacheDir);
    const dbPath = join(cacheDir, CACHE_DB_FILENAME);
    return new QuoteCacheStore(openOrResetQuoteCacheDb(dbPath, options));
  }

  close(): void {
    if (this.inTx) {
      this.rollback();
    }
    this.db.close();
  }

  /**
   * Acquires an immediate SQLite write lock and reloads `seed`, `postingCount`,
   * and `bloom` inside the lock so concurrent writers never overwrite newer
   * Bloom bits or posting counts with stale pre-lock snapshots.
   */
  beginWrite(): void {
    if (this.inTx) return;
    this.db.exec("BEGIN IMMEDIATE;");
    this.inTx = true;
    try {
      this.reloadMetaLocked();
    } catch (err: unknown) {
      this.rollback();
      throw err;
    }
  }

  commitWrite(): void {
    if (!this.inTx) return;
    this.syncBloomAndMeta();
    this.db.exec("COMMIT;");
    this.inTx = false;
    tightenDbFilePermissions(this.dbPath);
  }

  rollback(): void {
    if (!this.inTx) return;
    try {
      this.db.exec("ROLLBACK;");
    } finally {
      this.inTx = false;
      this.bloomDirty = false;
      this.bloomNeedsRebuild = false;
      this.excludeHashDirty = false;
    }
  }

  /**
   * Refreshes in-memory `seed`, `postingCount`, and `bloom` from committed
   * SQLite state so read-only queries observe writes committed by other stores.
   */
  refreshReadState(): void {
    if (this.inTx) return;
    this.reloadMetaLocked();
  }

  setExcludeHashHex(hex: string): void {
    this.beginWrite();
    if (this.excludeHashHex === hex) return;
    this.excludeHashHex = hex;
    this.excludeHashDirty = true;
  }

  listFiles(): Map<string, StoredFileRow> {
    const stmt = this.db.prepare(
      "SELECT file_id, path_hash, format, dev, ino, size, mtime_ns, offset, head_len, head_hash, role_state, excluded FROM files",
    );
    stmt.setReadBigInts(true);
    const out = new Map<string, StoredFileRow>();
    for (const row of stmt.all()) {
      const parsed = parseStoredFileRow(row);
      if (parsed !== null) {
        out.set(parsed.pathHashHex, parsed);
      }
    }
    return out;
  }

  upsertFile(input: {
    readonly pathHash: Buffer;
    readonly format: number;
    readonly dev: bigint;
    readonly ino: bigint;
    readonly size: number;
    readonly mtimeNs: bigint;
    readonly offset: number;
    readonly headLen: number;
    readonly headHash: Buffer;
    readonly roleState?: number;
    readonly excluded?: number;
  }): number {
    this.beginWrite();
    const stmt = this.db.prepare(`
      INSERT INTO files (path_hash, format, dev, ino, size, mtime_ns, offset, head_len, head_hash, role_state, excluded)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(path_hash) DO UPDATE SET
        format = excluded.format,
        dev = excluded.dev,
        ino = excluded.ino,
        size = excluded.size,
        mtime_ns = excluded.mtime_ns,
        offset = excluded.offset,
        head_len = excluded.head_len,
        head_hash = excluded.head_hash,
        role_state = excluded.role_state,
        excluded = excluded.excluded
      RETURNING file_id
    `);
    const row = stmt.get(
      input.pathHash,
      input.format,
      input.dev,
      input.ino,
      input.size,
      input.mtimeNs,
      input.offset,
      input.headLen,
      input.headHash,
      input.roleState ?? 0,
      input.excluded ?? 0,
    );
    const fileId = toSafeNumber(row?.["file_id"]);
    if (fileId === null) {
      throw new OwnerQuoteCacheError("cache_io_error");
    }
    return fileId;
  }

  deleteFilePostings(fileId: number): void {
    this.beginWrite();
    const deleted = this.db
      .prepare("DELETE FROM postings WHERE doc_id IN (SELECT doc_id FROM docs WHERE file_id = ?)")
      .run(fileId);
    const removed = Number(deleted.changes);
    this.postingCount = Math.max(0, this.postingCount - removed);
    this.db.prepare("DELETE FROM docs WHERE file_id = ?").run(fileId);
  }

  deleteFileRecord(fileId: number): void {
    this.deleteFilePostings(fileId);
    this.db.prepare("DELETE FROM files WHERE file_id = ?").run(fileId);
  }

  createDoc(fileId: number, atMs = Date.now(), hasTs = true): number {
    this.beginWrite();
    const res = this.stmtInsertDoc.run(fileId, Math.trunc(atMs), hasTs ? 1 : 0);
    return Number(res.lastInsertRowid);
  }

  refreshFallbackDocTimestamps(fileId: number, fallbackAtMs: number): void {
    this.beginWrite();
    this.db
      .prepare("UPDATE docs SET at_ms = ? WHERE file_id = ? AND has_ts = 0")
      .run(Math.trunc(fallbackAtMs), fileId);
  }

  insertPosting(hash: bigint, pass: number, docId: number, pos: number): void {
    const res = this.stmtInsertPosting.run(hash, pass, docId, pos);
    if (Number(res.changes) > 0) {
      this.postingCount += 1;
      if (this.bloom !== null && !this.bloomNeedsRebuild) {
        bloomAddHash(this.bloom, hash);
        this.bloomDirty = true;
      }
    }
  }

  queryPostings(
    hash: bigint,
    passMode: OwnerQuotePass,
    minAtMs = 0,
  ): readonly ShinglePosting[] {
    if (this.bloom !== null && !bloomMayContainHash(this.bloom, hash)) {
      return [];
    }
    const excludedPass = passMode === "prose" ? PASS_RAW_ONLY : PASS_PROSE_ONLY;
    const rows = this.stmtSelectPostings.all(hash, Math.trunc(minAtMs));
    if (rows.length === 0) return [];
    const out: ShinglePosting[] = [];
    for (const row of rows) {
      const pass = row["pass"];
      const docIdx = row["doc_id"];
      const pos = row["pos"];
      if (typeof pass !== "number" || typeof docIdx !== "number" || typeof pos !== "number") {
        continue;
      }
      if (pass === excludedPass) continue;
      out.push({ docIdx, pos });
    }
    return out;
  }

  private reloadMetaLocked(): void {
    const meta = readCacheMetaState(this.db);
    if (meta === null) {
      throw new OwnerQuoteCacheError("cache_io_error");
    }
    this.seed = meta.seed;
    this.postingCount = meta.postingCount;
    this.excludeHashHex = meta.excludeHashHex;
    this.bloom = meta.bloomCorrupt ? null : meta.bloom;
    this.bloomDirty = false;
    this.bloomNeedsRebuild = meta.bloomCorrupt;
    this.excludeHashDirty = false;
  }

  private syncBloomAndMeta(): void {
    this.stmtPutMeta.run("posting_count", Buffer.from(String(this.postingCount), "utf8"));
    if (this.excludeHashDirty) {
      this.stmtPutMeta.run("exclude_hash", Buffer.from(this.excludeHashHex, "utf8"));
      this.excludeHashDirty = false;
    }
    const targetBytes = computeTargetBloomBytes(this.postingCount);
    if (targetBytes === 0) {
      this.clearBloomIfPresent();
      return;
    }
    if (
      this.bloomNeedsRebuild ||
      this.bloom === null ||
      this.bloom.byteLength < targetBytes
    ) {
      this.bloom = rebuildAndPersistBloomInTx(this.db, targetBytes);
      this.bloomDirty = false;
      this.bloomNeedsRebuild = false;
      return;
    }
    if (this.bloomDirty) {
      this.stmtPutMeta.run("bloom", this.bloom);
      this.stmtPutMeta.run("bloom_sha256", computeBloomSha256(this.bloom));
      this.bloomDirty = false;
    }
  }

  private clearBloomIfPresent(): void {
    if (this.bloom === null && !this.bloomNeedsRebuild) return;
    this.db.prepare("DELETE FROM meta WHERE key IN ('bloom', 'bloom_sha256')").run();
    this.bloom = null;
    this.bloomDirty = false;
    this.bloomNeedsRebuild = false;
  }
}
