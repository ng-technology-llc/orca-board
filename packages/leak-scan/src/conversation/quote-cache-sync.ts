import { createHash } from "node:crypto";
import { accessSync, constants, fstatSync, statSync } from "node:fs";
import type { OwnerQuoteConversationFormat } from "../leak-guard/owner-quote-conversation.ts";
import {
  buildShingleKey,
  stripCodeForProse,
  tokenizeMixedUnits,
  type QuoteToken,
} from "../leak-guard/owner-quote-matcher.ts";
import {
  discoverConversationFiles,
  type DiscoveredConversationFile,
} from "./conversation-discovery.ts";
import {
  isMissingTranscriptPathError,
  toTranscriptUnreadableError,
} from "./quote-cache-lock.ts";
import {
  PASS_BOTH,
  PASS_PROSE_ONLY,
  PASS_RAW_ONLY,
  type QuoteCacheStore,
  type StoredFileRow,
} from "./quote-cache-store.ts";
import { areTokenStreamsEqual, hashShingleToInt64 } from "./shingle-hash.ts";
import {
  HEAD_FINGERPRINT_MAX_BYTES,
  readHeadFingerprintFromFd,
  scanTranscriptFileRange,
  withOpenedReadFd,
  type FileHeadFingerprint,
} from "./transcript-scanner.ts";

const FORMAT_CLAUDE = 1;
const FORMAT_AGY = 2;

interface StatSnapshot {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly size: number;
  readonly mtimeNs: bigint;
}

interface DiscoveredFileWithStat {
  readonly file: DiscoveredConversationFile;
  readonly st: StatSnapshot;
  readonly pathHash: Buffer;
  readonly pathHashHex: string;
  readonly formatCode: number;
}

function encodeFormat(format: OwnerQuoteConversationFormat): number {
  return format === "claude_code" ? FORMAT_CLAUDE : FORMAT_AGY;
}

function hashCanonicalPath(filePath: string): Buffer {
  return createHash("sha256").update(filePath, "utf8").digest();
}

function indexTokensIntoStore(
  store: QuoteCacheStore,
  docId: number,
  tokens: readonly QuoteToken[],
  pass: number,
  shingleK: number,
): void {
  if (tokens.length < shingleK) return;
  const lastStart = tokens.length - shingleK;
  for (let pos = 0; pos <= lastStart; pos += 1) {
    const key = buildShingleKey(tokens, pos, shingleK);
    const hash = hashShingleToInt64(key, store.seed);
    store.insertPosting(hash, pass, docId, pos);
  }
}

function indexOwnerMessages(
  store: QuoteCacheStore,
  fileId: number,
  messages: readonly string[],
  shingleK: number,
): void {
  for (const rawMessage of messages) {
    const trimmed = rawMessage.trim();
    if (trimmed.length === 0) continue;
    const proseTokens = tokenizeMixedUnits(stripCodeForProse(trimmed));
    const rawTokens = tokenizeMixedUnits(trimmed);
    if (proseTokens.length < shingleK && rawTokens.length < shingleK) continue;
    const docId = store.createDoc(fileId);
    if (areTokenStreamsEqual(proseTokens, rawTokens)) {
      indexTokensIntoStore(store, docId, proseTokens, PASS_BOTH, shingleK);
    } else {
      indexTokensIntoStore(store, docId, proseTokens, PASS_PROSE_ONLY, shingleK);
      indexTokensIntoStore(store, docId, rawTokens, PASS_RAW_ONLY, shingleK);
    }
  }
}

function toStatSnapshot(st: { isFile(): boolean; dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint }): StatSnapshot | null {
  if (!st.isFile()) return null;
  const size = Number(st.size);
  return Number.isSafeInteger(size) && size >= 0
    ? { dev: st.dev, ino: st.ino, size, mtimeNs: st.mtimeNs }
    : null;
}

function statFileQuietly(filePath: string): StatSnapshot | null {
  try {
    const snap = toStatSnapshot(statSync(filePath, { bigint: true }));
    if (snap === null) return null;
    accessSync(filePath, constants.R_OK);
    return snap;
  } catch (err: unknown) {
    if (isMissingTranscriptPathError(err)) return null;
    throw toTranscriptUnreadableError(err);
  }
}

function collectDiscoveredStats(
  roots: readonly string[],
): readonly DiscoveredFileWithStat[] {
  const out: DiscoveredFileWithStat[] = [];
  for (const file of discoverConversationFiles(roots)) {
    const st = statFileQuietly(file.path);
    if (st === null) continue;
    const pathHash = hashCanonicalPath(file.path);
    out.push({
      file,
      st,
      pathHash,
      pathHashHex: pathHash.toString("hex"),
      formatCode: encodeFormat(file.format),
    });
  }
  return out;
}

function isUnchangedFile(
  cached: StoredFileRow,
  formatCode: number,
  st: StatSnapshot,
): boolean {
  return (
    cached.format === formatCode &&
    cached.dev === st.dev &&
    cached.ino === st.ino &&
    cached.size === st.size &&
    cached.mtimeNs === st.mtimeNs
  );
}

function needsAnyWrite(
  items: readonly DiscoveredFileWithStat[],
  cachedFiles: ReadonlyMap<string, StoredFileRow>,
): boolean {
  if (items.length !== cachedFiles.size) return true;
  for (const item of items) {
    const cached = cachedFiles.get(item.pathHashHex);
    if (cached === undefined || !isUnchangedFile(cached, item.formatCode, item.st)) {
      return true;
    }
  }
  return false;
}

function canAttemptIncrementalAppend(
  cached: StoredFileRow | undefined,
  formatCode: number,
  st: StatSnapshot,
): cached is StoredFileRow {
  if (cached === undefined) return false;
  return (
    cached.format === formatCode &&
    cached.dev === st.dev &&
    cached.ino === st.ino &&
    cached.offset > 0 &&
    st.size >= cached.offset
  );
}

function upsertAndIndexFile(params: {
  readonly store: QuoteCacheStore;
  readonly item: DiscoveredFileWithStat;
  readonly offset: number;
  readonly head: FileHeadFingerprint;
  readonly messages: readonly string[];
  readonly shingleK: number;
}): void {
  const { store, item, offset, head, messages, shingleK } = params;
  const fileId = store.upsertFile({
    pathHash: item.pathHash, format: item.formatCode,
    dev: item.st.dev, ino: item.st.ino, size: item.st.size, mtimeNs: item.st.mtimeNs,
    offset, headLen: head.headLen, headHash: head.headHash,
  });
  indexOwnerMessages(store, fileId, messages, shingleK);
}

function applyIncrementalAppend(params: {
  readonly store: QuoteCacheStore;
  readonly item: DiscoveredFileWithStat;
  readonly cached: StoredFileRow;
  readonly fd: number;
  readonly shingleK: number;
}): number | null {
  const { store, item, cached, fd, shingleK } = params;
  const currentHead = readHeadFingerprintFromFd(fd, cached.headLen);
  if (currentHead.headLen !== cached.headLen || !currentHead.headHash.equals(cached.headHash)) {
    return null;
  }
  const scan = scanTranscriptFileRange({
    fd, format: item.file.format, startOffset: cached.offset, fileSize: item.st.size, captureHead: false,
  });
  const head: FileHeadFingerprint =
    cached.headLen < HEAD_FINGERPRINT_MAX_BYTES && item.st.size > cached.headLen
      ? readHeadFingerprintFromFd(fd, HEAD_FINGERPRINT_MAX_BYTES)
      : { headLen: cached.headLen, headHash: cached.headHash };
  upsertAndIndexFile({ store, item, offset: scan.newOffset, head, messages: scan.messages, shingleK });
  return scan.bytesRead;
}

function applyFullReindex(params: {
  readonly store: QuoteCacheStore;
  readonly item: DiscoveredFileWithStat;
  readonly cached: StoredFileRow | undefined;
  readonly fd: number;
  readonly shingleK: number;
}): number {
  const { store, item, cached, fd, shingleK } = params;
  if (cached !== undefined) store.deleteFilePostings(cached.fileId);
  const scan = scanTranscriptFileRange({
    fd, format: item.file.format, startOffset: 0, fileSize: item.st.size, captureHead: true,
  });
  const head = scan.head ?? readHeadFingerprintFromFd(fd, HEAD_FINGERPRINT_MAX_BYTES);
  upsertAndIndexFile({ store, item, offset: scan.newOffset, head, messages: scan.messages, shingleK });
  return scan.bytesRead;
}

function processSingleFileLocked(params: {
  readonly store: QuoteCacheStore;
  readonly item: DiscoveredFileWithStat;
  readonly cachedFiles: ReadonlyMap<string, StoredFileRow>;
  readonly seenHashes: Set<string>;
  readonly shingleK: number;
}): { readonly counted: boolean; readonly bytesRead: number } {
  const { store, item, cachedFiles, seenHashes, shingleK } = params;
  seenHashes.add(item.pathHashHex);
  const cached = cachedFiles.get(item.pathHashHex);
  if (cached !== undefined && isUnchangedFile(cached, item.formatCode, item.st)) {
    return { counted: true, bytesRead: 0 };
  }
  try {
    const bytesRead = withOpenedReadFd(item.file.path, (fd) => {
      const fdStat = toStatSnapshot(fstatSync(fd, { bigint: true }));
      if (fdStat === null) return 0;
      const liveItem: DiscoveredFileWithStat = { ...item, st: fdStat };
      if (cached !== undefined && isUnchangedFile(cached, liveItem.formatCode, fdStat)) return 0;
      if (canAttemptIncrementalAppend(cached, liveItem.formatCode, fdStat)) {
        const appended = applyIncrementalAppend({ store, item: liveItem, cached, fd, shingleK });
        if (appended !== null) return appended;
      }
      return applyFullReindex({ store, item: liveItem, cached, fd, shingleK });
    });
    return { counted: true, bytesRead };
  } catch (err: unknown) {
    if (isMissingTranscriptPathError(err)) return { counted: false, bytesRead: 0 };
    throw toTranscriptUnreadableError(err);
  }
}

export function syncStoreWithRoots(
  store: QuoteCacheStore,
  roots: readonly string[],
  shingleK: number,
): { readonly files: number; readonly bytesRead: number } {
  const probeItems = collectDiscoveredStats(roots);
  if (!needsAnyWrite(probeItems, store.listFiles())) {
    return { files: probeItems.length, bytesRead: 0 };
  }

  // Acquire the write lock FIRST, then re-discover/re-stat disk files and re-read
  // SQLite file offsets, Bloom, and posting count inside the transaction so
  // concurrent writers never roll back newer appends or prune newly added files.
  store.beginWrite();
  try {
    const items = collectDiscoveredStats(roots);
    const cachedFiles = store.listFiles();
    if (!needsAnyWrite(items, cachedFiles)) {
      store.rollback();
      return { files: items.length, bytesRead: 0 };
    }
    const seenHashes = new Set<string>();
    let files = 0;
    let bytesRead = 0;
    for (const item of items) {
      const outcome = processSingleFileLocked({
        store, item, cachedFiles, seenHashes, shingleK,
      });
      if (outcome.counted) {
        files += 1;
        bytesRead += outcome.bytesRead;
      }
    }
    for (const [hashHex, row] of cachedFiles.entries()) {
      if (!seenHashes.has(hashHex)) {
        store.deleteFileRecord(row.fileId);
      }
    }
    store.commitWrite();
    return { files, bytesRead };
  } catch (err: unknown) {
    store.rollback();
    throw err;
  }
}
