import { join } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  CACHE_DB_FILENAME,
  OwnerQuoteCacheError,
  ensureCacheDirWritable,
  openOrResetQuoteCacheDb,
  parseStoredFileRow,
  toSafeNumber,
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
  type OwnerQuoteCacheErrorCode,
  type StoredFileRow,
};

export const PASS_BOTH = 0;
export const PASS_PROSE_ONLY = 1;
export const PASS_RAW_ONLY = 2;

export interface UpsertFileInput {
  readonly pathHash: Buffer;
  readonly format: number;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly size: number;
  readonly mtimeNs: bigint;
  readonly offset: number;
  readonly headLen: number;
  readonly headHash: Buffer;
}

export interface PostingMatch {
  readonly docId: number;
  readonly pos: number;
}

export class QuoteCacheStore {
  readonly seed: ShingleHashSeed;
  private readonly db: DatabaseSync;
  private readonly stmtInsertDoc: StatementSync;
  private readonly stmtInsertPosting: StatementSync;
  private readonly stmtSelectPostings: StatementSync;
  private readonly stmtPutMeta: StatementSync;
  private postingCount: number;
  private bloom: Uint8Array | null;
  private bloomDirty = false;
  private inTx = false;

  private constructor(opened: OpenedQuoteCacheDb) {
    this.db = opened.db;
    this.seed = opened.seed;
    this.postingCount = opened.postingCount;
    this.bloom = opened.bloom;
    this.stmtInsertDoc = this.db.prepare("INSERT INTO docs (file_id) VALUES (?)");
    this.stmtInsertPosting = this.db.prepare(
      "INSERT OR IGNORE INTO postings (hash, pass, doc_id, pos) VALUES (?, ?, ?, ?)",
    );
    this.stmtSelectPostings = this.db.prepare(
      "SELECT pass, doc_id, pos FROM postings WHERE hash = ?",
    );
    this.stmtPutMeta = this.db.prepare(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    );
  }

  static open(cacheDir: string): QuoteCacheStore {
    ensureCacheDirWritable(cacheDir);
    const dbPath = join(cacheDir, CACHE_DB_FILENAME);
    return new QuoteCacheStore(openOrResetQuoteCacheDb(dbPath));
  }

  close(): void {
    if (this.inTx) {
      this.rollback();
    }
    this.db.close();
  }

  beginWrite(): void {
    if (this.inTx) return;
    this.db.exec("BEGIN IMMEDIATE;");
    this.inTx = true;
  }

  commitWrite(): void {
    if (!this.inTx) return;
    this.syncBloomAndMeta();
    this.db.exec("COMMIT;");
    this.inTx = false;
  }

  rollback(): void {
    if (!this.inTx) return;
    try {
      this.db.exec("ROLLBACK;");
    } finally {
      this.inTx = false;
    }
  }

  listFiles(): Map<string, StoredFileRow> {
    const stmt = this.db.prepare(
      "SELECT file_id, path_hash, format, dev, ino, size, mtime_ns, offset, head_len, head_hash FROM files",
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

  upsertFile(input: UpsertFileInput): number {
    this.beginWrite();
    const stmt = this.db.prepare(`
      INSERT INTO files (path_hash, format, dev, ino, size, mtime_ns, offset, head_len, head_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(path_hash) DO UPDATE SET
        format = excluded.format,
        dev = excluded.dev,
        ino = excluded.ino,
        size = excluded.size,
        mtime_ns = excluded.mtime_ns,
        offset = excluded.offset,
        head_len = excluded.head_len,
        head_hash = excluded.head_hash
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

  createDoc(fileId: number): number {
    this.beginWrite();
    const res = this.stmtInsertDoc.run(fileId);
    return Number(res.lastInsertRowid);
  }

  insertPosting(hash: bigint, pass: number, docId: number, pos: number): void {
    const res = this.stmtInsertPosting.run(hash, pass, docId, pos);
    if (Number(res.changes) > 0) {
      this.postingCount += 1;
      if (this.bloom !== null) {
        bloomAddHash(this.bloom, hash);
        this.bloomDirty = true;
      }
    }
  }

  queryPostings(hash: bigint, mode: "prose" | "raw"): readonly PostingMatch[] {
    if (this.bloom !== null && !bloomMayContainHash(this.bloom, hash)) {
      return [];
    }
    const excludedPass = mode === "prose" ? PASS_RAW_ONLY : PASS_PROSE_ONLY;
    const rows = this.stmtSelectPostings.all(hash);
    if (rows.length === 0) return [];
    const out: PostingMatch[] = [];
    for (const row of rows) {
      const pass = row["pass"];
      const docId = row["doc_id"];
      const pos = row["pos"];
      if (typeof pass !== "number" || typeof docId !== "number" || typeof pos !== "number") {
        continue;
      }
      if (pass === excludedPass) continue;
      out.push({ docId, pos });
    }
    return out;
  }

  private syncBloomAndMeta(): void {
    this.stmtPutMeta.run("posting_count", Buffer.from(String(this.postingCount), "utf8"));
    const targetBytes = computeTargetBloomBytes(this.postingCount);
    if (targetBytes === 0) {
      this.clearBloomIfPresent();
      return;
    }
    if (this.bloom === null || this.bloom.byteLength < targetBytes) {
      this.rebuildBloom(targetBytes);
      return;
    }
    if (this.bloomDirty) {
      this.stmtPutMeta.run("bloom", this.bloom);
      this.bloomDirty = false;
    }
  }

  private clearBloomIfPresent(): void {
    if (this.bloom === null) return;
    this.db.prepare("DELETE FROM meta WHERE key = 'bloom'").run();
    this.bloom = null;
    this.bloomDirty = false;
  }

  private rebuildBloom(targetBytes: number): void {
    const rebuilt = new Uint8Array(targetBytes);
    const stmt = this.db.prepare("SELECT DISTINCT hash FROM postings");
    stmt.setReadBigInts(true);
    for (const row of stmt.all()) {
      const hash = row["hash"];
      if (typeof hash === "bigint") {
        bloomAddHash(rebuilt, hash);
      }
    }
    this.bloom = rebuilt;
    this.stmtPutMeta.run("bloom", rebuilt);
    this.bloomDirty = false;
  }
}
