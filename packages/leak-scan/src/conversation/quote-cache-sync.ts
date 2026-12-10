import { createHash } from "node:crypto";
import { accessSync, constants, statSync } from "node:fs";
import type { OwnerQuoteConversationFormat } from "../leak-guard/owner-quote-conversation.ts";
import { buildShingleKey, stripCodeForProse, tokenizeMixedUnits, type QuoteToken } from "../leak-guard/owner-quote-matcher.ts";
import { discoverConversationFiles, type DiscoveredConversationFile } from "./conversation-discovery.ts";
import { emptyOwnerQuoteExcludeList, type OwnerQuoteExcludeList } from "./exclude-list.ts";
import { isMissingTranscriptPathError, toCacheIoError, toTranscriptUnreadableError } from "./quote-cache-lock.ts";
import { PASS_BOTH, PASS_PROSE_ONLY, PASS_RAW_ONLY, type QuoteCacheStore, type StoredFileRow } from "./quote-cache-store.ts";
import { areTokenStreamsEqual, hashShingleToInt64 } from "./shingle-hash.ts";
import {
  ROLE_STATE_MARKED, isClaudeTranscriptExcludedByContent, isTranscriptUnchanged,
  readTranscriptDiskUpdate, toTranscriptStatSnapshot,
  type DatedOwnerMessage, type FileHeadFingerprint, type TranscriptStatSnapshot,
} from "./transcript-scanner.ts";

const FORMAT_CLAUDE = 1;
const FORMAT_AGY = 2;
const EMPTY_HEAD_HASH = Buffer.alloc(0);

export interface SyncStoreOptions {
  readonly excludeList?: OwnerQuoteExcludeList;
}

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
    store.insertPosting(hashShingleToInt64(key, store.seed), pass, docId, pos);
  }
}

function indexOwnerMessages(
  store: QuoteCacheStore,
  fileId: number,
  messages: readonly DatedOwnerMessage[],
  shingleK: number,
): void {
  for (const rawMessage of messages) {
    const trimmed = rawMessage.text.trim();
    if (trimmed.length === 0) continue;
    const proseTokens = tokenizeMixedUnits(stripCodeForProse(trimmed));
    const rawTokens = tokenizeMixedUnits(trimmed);
    if (proseTokens.length < shingleK && rawTokens.length < shingleK) continue;
    const docId = store.createDoc(fileId, rawMessage.atMs, rawMessage.hasTimestamp);
    if (areTokenStreamsEqual(proseTokens, rawTokens)) {
      indexTokensIntoStore(store, docId, proseTokens, PASS_BOTH, shingleK);
      continue;
    }
    indexTokensIntoStore(store, docId, proseTokens, PASS_PROSE_ONLY, shingleK);
    indexTokensIntoStore(store, docId, rawTokens, PASS_RAW_ONLY, shingleK);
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

function collectDiscoveredStats(roots: readonly string[]): readonly DiscoveredFileWithStat[] {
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

function upsertExcludedFile(
  store: QuoteCacheStore,
  item: DiscoveredFileWithStat,
  st: TranscriptStatSnapshot,
  cached: StoredFileRow | undefined,
): void {
  if (cached !== undefined && cached.excluded === 0) store.deleteFilePostings(cached.fileId);
  store.upsertFile({
    pathHash: item.pathHash, format: item.formatCode,
    dev: st.dev, ino: st.ino, size: st.size, mtimeNs: st.mtimeNs,
    offset: 0, headLen: 0, headHash: EMPTY_HEAD_HASH, roleState: 0, excluded: 1,
  });
}

function upsertAndIndexFile(params: {
  readonly store: QuoteCacheStore;
  readonly item: DiscoveredFileWithStat;
  readonly st: TranscriptStatSnapshot;
  readonly offset: number;
  readonly head: FileHeadFingerprint;
  readonly roleState: number;
  readonly reindex: boolean;
  readonly messages: readonly DatedOwnerMessage[];
  readonly shingleK: number;
}): void {
  const { store, item, st, offset, head, roleState, reindex, messages, shingleK } = params;
  const fileId = store.upsertFile({
    pathHash: item.pathHash, format: item.formatCode,
    dev: st.dev, ino: st.ino, size: st.size, mtimeNs: st.mtimeNs,
    offset, headLen: head.headLen, headHash: head.headHash, roleState, excluded: 0,
  });
  if (roleState !== ROLE_STATE_MARKED) {
    if (!reindex) {
      store.refreshFallbackDocTimestamps(fileId, Number(st.mtimeNs / 1_000_000n));
    }
    indexOwnerMessages(store, fileId, messages, shingleK);
  }
}

function checkExcludedOnFileStart(
  item: DiscoveredFileWithStat,
  excludeList: OwnerQuoteExcludeList,
): boolean | null {
  if (excludeList.sessions.has(item.file.sessionId)) return true;
  if (
    item.file.format === "claude_code" &&
    (excludeList.cwdPrefixes.length > 0 || excludeList.sessions.size > 0)
  ) {
    return isClaudeTranscriptExcludedByContent({
      filePath: item.file.path,
      pathSessionId: item.file.sessionId,
      excludeList,
    });
  }
  return false;
}

type CachedDisposition = "skip" | "missing" | "reindex" | "incremental";

function resolveCachedDisposition(params: {
  readonly store: QuoteCacheStore;
  readonly item: DiscoveredFileWithStat;
  readonly cached: StoredFileRow;
  readonly excludeList: OwnerQuoteExcludeList;
  readonly excludeChanged: boolean;
}): CachedDisposition {
  const { store, item, cached, excludeList, excludeChanged } = params;
  const unchanged = isTranscriptUnchanged(cached, item.formatCode, item.st);
  if (!excludeChanged) return unchanged ? "skip" : "incremental";
  const nowExcluded = checkExcludedOnFileStart(item, excludeList);
  if (nowExcluded === null) return "missing";
  if (nowExcluded) {
    if (cached.excluded === 0 || !unchanged) {
      upsertExcludedFile(store, item, item.st, cached);
    }
    return "skip";
  }
  if (cached.excluded === 1) return "reindex";
  return unchanged ? "skip" : "incremental";
}

function processSingleFileLocked(params: {
  readonly store: QuoteCacheStore;
  readonly item: DiscoveredFileWithStat;
  readonly cachedFiles: ReadonlyMap<string, StoredFileRow>;
  readonly seenHashes: Set<string>;
  readonly shingleK: number;
  readonly excludeList: OwnerQuoteExcludeList;
  readonly excludeChanged: boolean;
}): { readonly counted: boolean; readonly bytesRead: number } {
  const { store, item, cachedFiles, seenHashes, shingleK, excludeList, excludeChanged } = params;
  seenHashes.add(item.pathHashHex);
  const cached = cachedFiles.get(item.pathHashHex);

  if (excludeList.sessions.has(item.file.sessionId)) {
    const sameExcluded = cached !== undefined && cached.excluded === 1 && isTranscriptUnchanged(cached, item.formatCode, item.st);
    if (!sameExcluded) upsertExcludedFile(store, item, item.st, cached);
    return { counted: true, bytesRead: 0 };
  }

  let forceReindex = false;
  if (cached !== undefined) {
    const action = resolveCachedDisposition({ store, item, cached, excludeList, excludeChanged });
    if (action === "skip" || action === "missing") {
      return { counted: action === "skip", bytesRead: 0 };
    }
    forceReindex = action === "reindex";
  }

  const update = readTranscriptDiskUpdate({
    filePath: item.file.path, format: item.file.format, formatCode: item.formatCode,
    pathSessionId: item.file.sessionId, cached, excludeList, forceReindex,
  });
  if (update.kind !== "write") {
    if (update.kind === "excluded") upsertExcludedFile(store, item, update.st, cached);
    return { counted: update.kind !== "missing", bytesRead: 0 };
  }
  if (update.reindex && cached !== undefined) store.deleteFilePostings(cached.fileId);
  upsertAndIndexFile({
    store, item, st: update.st, offset: update.offset, head: update.head,
    roleState: update.roleState, reindex: update.reindex, messages: update.messages, shingleK,
  });
  return { counted: true, bytesRead: update.bytesRead };
}

function runSyncWriteTx(
  store: QuoteCacheStore,
  roots: readonly string[],
  shingleK: number,
  excludeList: OwnerQuoteExcludeList,
): { readonly files: number; readonly bytesRead: number } {
  const items = collectDiscoveredStats(roots);
  const cachedFiles = store.listFiles();
  const excludeChanged = store.excludeHashHex !== excludeList.digestHex;
  if (!excludeChanged && !needsAnyWrite(items, cachedFiles)) {
    store.rollback();
    return { files: items.length, bytesRead: 0 };
  }
  const seenHashes = new Set<string>();
  let files = 0;
  let bytesRead = 0;
  for (const item of items) {
    const outcome = processSingleFileLocked({
      store, item, cachedFiles, seenHashes, shingleK, excludeList, excludeChanged,
    });
    if (outcome.counted) {
      files += 1;
      bytesRead += outcome.bytesRead;
    }
  }
  for (const [hashHex, row] of cachedFiles.entries()) {
    if (!seenHashes.has(hashHex)) store.deleteFileRecord(row.fileId);
  }
  store.setExcludeHashHex(excludeList.digestHex);
  store.commitWrite();
  return { files, bytesRead };
}

export function syncStoreWithRoots(
  store: QuoteCacheStore,
  roots: readonly string[],
  shingleK: number,
  options?: SyncStoreOptions,
): { readonly files: number; readonly bytesRead: number } {
  const excludeList = options?.excludeList ?? emptyOwnerQuoteExcludeList();
  const probeItems = collectDiscoveredStats(roots);
  const probeExcludeChanged = store.excludeHashHex !== excludeList.digestHex;
  if (!probeExcludeChanged && !needsAnyWrite(probeItems, store.listFiles())) {
    return { files: probeItems.length, bytesRead: 0 };
  }
  try {
    store.beginWrite();
  } catch (err: unknown) {
    throw toCacheIoError(err);
  }
  try {
    return runSyncWriteTx(store, roots, shingleK, excludeList);
  } catch (err: unknown) {
    store.rollback();
    throw toCacheIoError(err);
  }
}
