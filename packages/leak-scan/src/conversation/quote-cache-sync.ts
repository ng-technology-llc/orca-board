import { createHash } from "node:crypto";
import { accessSync, constants, statSync } from "node:fs";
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
  toCacheIoError,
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
  isTranscriptUnchanged,
  readTranscriptDiskUpdate,
  toTranscriptStatSnapshot,
  type FileHeadFingerprint,
  type TranscriptStatSnapshot,
} from "./transcript-scanner.ts";

const FORMAT_CLAUDE = 1;
const FORMAT_AGY = 2;

interface DiscoveredFileWithStat {
  readonly file: DiscoveredConversationFile;
  readonly st: TranscriptStatSnapshot;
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

function statFileQuietly(filePath: string): TranscriptStatSnapshot | null {
  try {
    const snap = toTranscriptStatSnapshot(statSync(filePath, { bigint: true }));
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

function needsAnyWrite(
  items: readonly DiscoveredFileWithStat[],
  cachedFiles: ReadonlyMap<string, StoredFileRow>,
): boolean {
  if (items.length !== cachedFiles.size) return true;
  for (const item of items) {
    const cached = cachedFiles.get(item.pathHashHex);
    if (cached === undefined || !isTranscriptUnchanged(cached, item.formatCode, item.st)) {
      return true;
    }
  }
  return false;
}

function upsertAndIndexFile(params: {
  readonly store: QuoteCacheStore;
  readonly item: DiscoveredFileWithStat;
  readonly st: TranscriptStatSnapshot;
  readonly offset: number;
  readonly head: FileHeadFingerprint;
  readonly messages: readonly string[];
  readonly shingleK: number;
}): void {
  const { store, item, st, offset, head, messages, shingleK } = params;
  const fileId = store.upsertFile({
    pathHash: item.pathHash, format: item.formatCode,
    dev: st.dev, ino: st.ino, size: st.size, mtimeNs: st.mtimeNs,
    offset, headLen: head.headLen, headHash: head.headHash,
  });
  indexOwnerMessages(store, fileId, messages, shingleK);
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
  if (cached !== undefined && isTranscriptUnchanged(cached, item.formatCode, item.st)) {
    return { counted: true, bytesRead: 0 };
  }
  const update = readTranscriptDiskUpdate({
    filePath: item.file.path,
    format: item.file.format,
    formatCode: item.formatCode,
    cached,
  });
  if (update.kind === "missing") return { counted: false, bytesRead: 0 };
  if (update.kind === "unchanged") return { counted: true, bytesRead: 0 };
  if (update.reindex && cached !== undefined) {
    store.deleteFilePostings(cached.fileId);
  }
  upsertAndIndexFile({
    store,
    item,
    st: update.st,
    offset: update.offset,
    head: update.head,
    messages: update.messages,
    shingleK,
  });
  return { counted: true, bytesRead: update.bytesRead };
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
  try {
    store.beginWrite();
  } catch (err: unknown) {
    throw toCacheIoError(err);
  }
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
    throw toCacheIoError(err);
  }
}
