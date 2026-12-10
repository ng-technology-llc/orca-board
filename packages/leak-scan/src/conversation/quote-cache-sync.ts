import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import type { OwnerQuoteConversationFormat } from "../leak-guard/owner-quote-conversation.ts";
import {
  buildShingleKey,
  stripCodeForProse,
  tokenizeMixedUnits,
  type QuoteToken,
} from "../leak-guard/owner-quote-matcher.ts";
import { isIgnorableFsProbeError } from "../shared/types.ts";
import {
  discoverConversationFiles,
  type DiscoveredConversationFile,
} from "./conversation-discovery.ts";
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

function statFileQuietly(filePath: string): StatSnapshot | null {
  try {
    const st = statSync(filePath, { bigint: true });
    if (!st.isFile()) return null;
    const size = Number(st.size);
    if (!Number.isSafeInteger(size) || size < 0) return null;
    return { dev: st.dev, ino: st.ino, size, mtimeNs: st.mtimeNs };
  } catch (err: unknown) {
    if (isIgnorableFsProbeError(err)) return null;
    throw err;
  }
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

function applyIncrementalAppend(params: {
  readonly store: QuoteCacheStore;
  readonly file: DiscoveredConversationFile;
  readonly pathHash: Buffer;
  readonly formatCode: number;
  readonly st: StatSnapshot;
  readonly cached: StoredFileRow;
  readonly fd: number;
  readonly shingleK: number;
}): number | null {
  const { store, file, pathHash, formatCode, st, cached, fd, shingleK } = params;
  const currentHead = readHeadFingerprintFromFd(fd, cached.headLen);
  if (
    currentHead.headLen !== cached.headLen ||
    !currentHead.headHash.equals(cached.headHash)
  ) {
    return null;
  }
  const scan = scanTranscriptFileRange({
    fd,
    format: file.format,
    startOffset: cached.offset,
    fileSize: st.size,
    captureHead: false,
  });
  const refreshedHead: FileHeadFingerprint =
    cached.headLen < HEAD_FINGERPRINT_MAX_BYTES && st.size > cached.headLen
      ? readHeadFingerprintFromFd(fd, HEAD_FINGERPRINT_MAX_BYTES)
      : { headLen: cached.headLen, headHash: cached.headHash };
  const fileId = store.upsertFile({
    pathHash,
    format: formatCode,
    dev: st.dev,
    ino: st.ino,
    size: st.size,
    mtimeNs: st.mtimeNs,
    offset: scan.newOffset,
    headLen: refreshedHead.headLen,
    headHash: refreshedHead.headHash,
  });
  indexOwnerMessages(store, fileId, scan.messages, shingleK);
  return scan.bytesRead;
}

function applyFullReindex(params: {
  readonly store: QuoteCacheStore;
  readonly file: DiscoveredConversationFile;
  readonly pathHash: Buffer;
  readonly formatCode: number;
  readonly st: StatSnapshot;
  readonly cached: StoredFileRow | undefined;
  readonly fd: number;
  readonly shingleK: number;
}): number {
  const { store, file, pathHash, formatCode, st, cached, fd, shingleK } = params;
  if (cached !== undefined) {
    store.deleteFilePostings(cached.fileId);
  }
  const scan = scanTranscriptFileRange({
    fd,
    format: file.format,
    startOffset: 0,
    fileSize: st.size,
    captureHead: true,
  });
  const head = scan.head ?? readHeadFingerprintFromFd(fd, HEAD_FINGERPRINT_MAX_BYTES);
  const fileId = store.upsertFile({
    pathHash,
    format: formatCode,
    dev: st.dev,
    ino: st.ino,
    size: st.size,
    mtimeNs: st.mtimeNs,
    offset: scan.newOffset,
    headLen: head.headLen,
    headHash: head.headHash,
  });
  indexOwnerMessages(store, fileId, scan.messages, shingleK);
  return scan.bytesRead;
}

function processSingleFile(params: {
  readonly store: QuoteCacheStore;
  readonly file: DiscoveredConversationFile;
  readonly cachedFiles: ReadonlyMap<string, StoredFileRow>;
  readonly seenHashes: Set<string>;
  readonly shingleK: number;
}): { readonly counted: boolean; readonly bytesRead: number } {
  const { store, file, cachedFiles, seenHashes, shingleK } = params;
  const st = statFileQuietly(file.path);
  if (st === null) return { counted: false, bytesRead: 0 };

  const pathHash = hashCanonicalPath(file.path);
  const pathHashHex = pathHash.toString("hex");
  seenHashes.add(pathHashHex);

  const formatCode = encodeFormat(file.format);
  const cached = cachedFiles.get(pathHashHex);
  if (cached !== undefined && isUnchangedFile(cached, formatCode, st)) {
    return { counted: true, bytesRead: 0 };
  }

  try {
    const bytesRead = withOpenedReadFd(file.path, (fd) => {
      if (canAttemptIncrementalAppend(cached, formatCode, st)) {
        const appended = applyIncrementalAppend({
          store, file, pathHash, formatCode, st, cached, fd, shingleK,
        });
        if (appended !== null) return appended;
      }
      return applyFullReindex({
        store, file, pathHash, formatCode, st, cached, fd, shingleK,
      });
    });
    return { counted: true, bytesRead };
  } catch (err: unknown) {
    if (isIgnorableFsProbeError(err)) return { counted: false, bytesRead: 0 };
    throw err;
  }
}

export function syncStoreWithRoots(
  store: QuoteCacheStore,
  roots: readonly string[],
  shingleK: number,
): { readonly files: number; readonly bytesRead: number } {
  const discovered = discoverConversationFiles(roots);
  const cachedFiles = store.listFiles();
  const seenHashes = new Set<string>();
  let files = 0;
  let bytesRead = 0;

  try {
    for (const file of discovered) {
      const outcome = processSingleFile({
        store, file, cachedFiles, seenHashes, shingleK,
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
  } catch (err: unknown) {
    store.rollback();
    throw err;
  }
  return { files, bytesRead };
}
