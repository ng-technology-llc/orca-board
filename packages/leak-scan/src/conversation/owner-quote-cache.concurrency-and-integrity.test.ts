import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import {
  OwnerQuoteCacheError,
  checkTextAgainstOwnerQuoteCache,
  inspectTextWithPostingLookup,
  updateOwnerQuoteCache,
} from "../index.ts";
import { CACHE_DB_FILENAME } from "./quote-cache-db.ts";
import { PASS_BOTH, QuoteCacheStore } from "./quote-cache-store.ts";
import { hashShingleToInt64 } from "./shingle-hash.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function writeClaudeTranscript(claudeRoot: string, name: string, quotes: readonly string[]): string {
  const filePath = join(claudeRoot, "projects", "-review-repo", `${name}.jsonl`);
  mkdirSync(dirname(filePath), { recursive: true });
  const lines = quotes.map((q) =>
    `${JSON.stringify({ type: "user", message: { role: "user", content: q } })}\n`,
  );
  writeFileSync(filePath, lines.join(""));
  return filePath;
}

function asUint8Array(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new Error("Expected Uint8Array blob from meta table");
  }
  return value;
}

function buildBulkQuotes(count: number, tag: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(
      `第${String(i)}条${tag}记录：每次合并前都要核对全部检查结果并且确认缓存内容里绝不出现任何明文片段和临时路径 alpha${String(i)} beta${String(i)} gamma${String(i)} delta${String(i)} epsilon${String(i)} zeta${String(i)} eta${String(i)} theta${String(i)} iota${String(i)} kappa${String(i)} lambda${String(i)} mu${String(i)}`,
    );
  }
  return out;
}

  it("finding 1: SQLITE_BUSY during concurrent write never deletes or replaces the live database", () => {
    const dir = makeTempDir("oq-rev1-");
    const claudeRoot = join(dir, "claude");
    const cacheDir = join(dir, "cache");
    const quote = "这条原话必须留在活库里，绝不能因为第二个连接撞上锁就被当成坏库删掉";
    writeClaudeTranscript(claudeRoot, "s1", [quote]);
    updateOwnerQuoteCache({ roots: [claudeRoot], cacheDir });

    const dbPath = join(cacheDir, CACHE_DB_FILENAME);
    const inoBefore = statSync(dbPath, { bigint: true }).ino;

    const holder = QuoteCacheStore.open(cacheDir, { busyTimeoutMs: 50 });
    try {
      holder.beginWrite();
      expect(() => QuoteCacheStore.open(cacheDir, { busyTimeoutMs: 50 })).toThrow(
        OwnerQuoteCacheError,
      );
      expect(statSync(dbPath, { bigint: true }).ino).toBe(inoBefore);
    } finally {
      holder.close();
    }

    const res = checkTextAgainstOwnerQuoteCache({ roots: [claudeRoot], cacheDir, text: quote });
    expect(res.matched).toBe(true);
  });

  it("finding 2: interleaved writes from two already-open stores do not lose earlier postings from Bloom", () => {
    const dir = makeTempDir("oq-rev2-");
    const claudeRoot = join(dir, "claude");
    const cacheDir = join(dir, "cache");
    // Seed >= 20,000 postings so Bloom filter is active
    const seedQuotes = buildBulkQuotes(450, "种子");
    writeClaudeTranscript(claudeRoot, "seed", seedQuotes);
    updateOwnerQuoteCache({ roots: [claudeRoot], cacheDir });

    // Open two stores concurrently before either writes
    const store1 = QuoteCacheStore.open(cacheDir, { busyTimeoutMs: 5_000 });
    const store2 = QuoteCacheStore.open(cacheDir, { busyTimeoutMs: 5_000 });
    const store1Hashes: bigint[] = [];
    const store2Hashes: bigint[] = [];
    try {
      store1.beginWrite();
      const doc1 = store1.createDoc(1);
      for (let i = 0; i < 400; i += 1) {
        const h = hashShingleToInt64(`s1\u001f${String(i)}\u001fa\u001fb\u001fc\u001fd`, store1.seed);
        store1Hashes.push(h);
        store1.insertPosting(h, PASS_BOTH, doc1, i);
      }
      store1.commitWrite();

      // store2 was opened BEFORE store1 committed; its write must preserve store1's Bloom bits
      store2.beginWrite();
      const doc2 = store2.createDoc(1);
      for (let i = 0; i < 50; i += 1) {
        const h = hashShingleToInt64(`s2\u001f${String(i)}\u001fa\u001fb\u001fc\u001fd`, store2.seed);
        store2Hashes.push(h);
        store2.insertPosting(h, PASS_BOTH, doc2, i);
      }
      store2.commitWrite();
    } finally {
      store1.close();
      store2.close();
    }

    const reader = QuoteCacheStore.open(cacheDir, { busyTimeoutMs: 5_000 });
    try {
      const found1 = store1Hashes.filter((h) => reader.queryPostings(h, "prose").length > 0).length;
      const found2 = store2Hashes.filter((h) => reader.queryPostings(h, "prose").length > 0).length;
      expect({ found1, found2 }).toEqual({
        found1: store1Hashes.length,
        found2: store2Hashes.length,
      });
    } finally {
      reader.close();
    }
  });

  it("findings 3, 4 & 7: >20,000 postings builds & persists checksummed Bloom and repairs corrupted Bloom content", () => {
    const dir = makeTempDir("oq-rev4-");
    const claudeRoot = join(dir, "claude");
    const cacheDir = join(dir, "cache");
    const quotes = buildBulkQuotes(450, "布隆");
    const targetQuote = quotes[220] ?? "";
    writeClaudeTranscript(claudeRoot, "bulk", quotes);

    updateOwnerQuoteCache({ roots: [claudeRoot], cacheDir });

    const dbPath = join(cacheDir, CACHE_DB_FILENAME);
    const inspectDb = new DatabaseSync(dbPath);
    try {
      const bloomRow = inspectDb.prepare("SELECT value FROM meta WHERE key = 'bloom'").get();
      const shaRow = inspectDb.prepare("SELECT value FROM meta WHERE key = 'bloom_sha256'").get();
      const bloomBytes = asUint8Array(bloomRow?.["value"]);
      const shaBytes = asUint8Array(shaRow?.["value"]);
      expect(bloomBytes.byteLength).toBeGreaterThanOrEqual(65_536);
      const expectedSha = createHash("sha256").update(bloomBytes).digest();
      expect(Buffer.from(shaBytes).equals(expectedSha)).toBe(true);

      // Corrupt Bloom content in-place with same valid byte length (all zeros)
      inspectDb
        .prepare("UPDATE meta SET value = ? WHERE key = 'bloom'")
        .run(Buffer.alloc(bloomBytes.byteLength, 0));
    } finally {
      inspectDb.close();
    }

    // Must detect checksum mismatch, rebuild Bloom, and still match targetQuote
    const hit = checkTextAgainstOwnerQuoteCache({
      roots: [claudeRoot],
      cacheDir,
      text: `复述一下：${targetQuote}`,
    });
    expect(hit.matched).toBe(true);

    const miss = checkTextAgainstOwnerQuoteCache({
      roots: [claudeRoot],
      cacheDir,
      text: "这是一段完全无关的普通句子，用来验证布隆过滤器工作时不会误拦。",
    });
    expect(miss.matched).toBe(false);

    // Repaired Bloom on disk must now match its stored checksum
    const verifyDb = new DatabaseSync(dbPath);
    try {
      const bloomRow = verifyDb.prepare("SELECT value FROM meta WHERE key = 'bloom'").get();
      const shaRow = verifyDb.prepare("SELECT value FROM meta WHERE key = 'bloom_sha256'").get();
      const repairedBloom = asUint8Array(bloomRow?.["value"]);
      const repairedSha = asUint8Array(shaRow?.["value"]);
      const digest = createHash("sha256").update(repairedBloom).digest();
      expect(Buffer.from(repairedSha).equals(digest)).toBe(true);
    } finally {
      verifyDb.close();
    }
  });

  it("finding 5: enforces 0700 on cache directory and 0600 on database files even when pre-existing with loose modes", () => {
    const dir = makeTempDir("oq-rev5-");
    const claudeRoot = join(dir, "claude");
    const cacheDir = join(dir, "cache");
    mkdirSync(cacheDir, { recursive: true, mode: 0o755 });
    chmodSync(cacheDir, 0o755);
    writeClaudeTranscript(claudeRoot, "s1", [
      "权限测试：缓存目录和数据库文件都不能让本机其他账号读取",
    ]);

    updateOwnerQuoteCache({ roots: [claudeRoot], cacheDir });
    const dbPath = join(cacheDir, CACHE_DB_FILENAME);
    expect(statSync(cacheDir).mode & 0o777).toBe(0o700);
    expect(statSync(dbPath).mode & 0o777).toBe(0o600);

    // Loosen permissions on existing dir + DB + sidecar -wal/-shm and verify re-open tightens them back
    chmodSync(cacheDir, 0o755);
    chmodSync(dbPath, 0o644);
    const walPath = `${dbPath}-wal`;
    const shmPath = `${dbPath}-shm`;
    writeFileSync(walPath, "", { mode: 0o644 });
    writeFileSync(shmPath, "", { mode: 0o644 });
    chmodSync(walPath, 0o644);
    chmodSync(shmPath, 0o644);

    updateOwnerQuoteCache({ roots: [claudeRoot], cacheDir });
    expect(statSync(cacheDir).mode & 0o777).toBe(0o700);
    expect(statSync(dbPath).mode & 0o777).toBe(0o600);
    expect(statSync(walPath).mode & 0o777).toBe(0o600);
    expect(statSync(shmPath).mode & 0o777).toBe(0o600);
  });

  it("finding 6: shared inspectTextWithPostingLookup executes the two-pass prose and unstripped rules", () => {
    const proseHit = inspectTextWithPostingLookup({
      text: "这是一个用来验证共用两段判定函数的中文长句子测试样本",
      proseThresholdUnits: 6,
      lookupPostings: (key, pass) =>
        key.length > 0 && pass === "prose" ? [{ docIdx: 1, pos: 0 }] : [],
    });
    expect(proseHit.matched).toBe(true);
    expect(proseHit.mode).toBe("prose");

    const rawOnly = inspectTextWithPostingLookup({
      text: "```ts\nconst alphaBetaGammaDelta = epsilonZetaEtaTheta(12345, 67890, 11111, 22222, 33333, 44444, 55555, 66666, 77777, 88888, 99999, 10101, 20202, 30303, 40404, 50505, 60606, 70707);\n```",
      unstrippedThresholdUnits: 12,
      lookupPostings: (key, pass) =>
        key.length > 0 && pass === "raw" ? [{ docIdx: 2, pos: 0 }] : [],
    });
    expect(rawOnly.matched).toBe(true);
    expect(rawOnly.mode).toBe("unstripped");
  });
