import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import {
  extractOwnerMessageFromLine,
  type OwnerQuoteConversationFormat,
} from "../leak-guard/owner-quote-conversation.ts";
import {
  isMissingTranscriptPathError,
  toTranscriptUnreadableError,
} from "./quote-cache-lock.ts";

const HEAD_FINGERPRINT_MAX_BYTES = 4096;
const READ_CHUNK_BYTES = 256 * 1024;
const NEWLINE_BYTE = 0x0a;

const CLAUDE_TYPE_USER_COMPACT = Buffer.from('"type":"user"', "utf8");
const CLAUDE_TYPE_USER_SPACED = Buffer.from('"type": "user"', "utf8");
const CLAUDE_TOOL_RESULT_MARKER = Buffer.from('"tool_result"', "utf8");
const CLAUDE_CONTENT_TOOL_ARR_1 = Buffer.from('"content":[{"type":"tool_result"', "utf8");
const CLAUDE_CONTENT_TOOL_ARR_2 = Buffer.from('"content":[{"tool_use_id"', "utf8");
const CLAUDE_TYPE_TEXT_COMPACT = Buffer.from('"type":"text"', "utf8");
const CLAUDE_TYPE_TEXT_SPACED = Buffer.from('"type": "text"', "utf8");
const AGY_USER_INPUT_MARKER = Buffer.from("USER_INPUT", "utf8");

export interface FileHeadFingerprint {
  readonly headLen: number;
  readonly headHash: Buffer;
}

interface IncrementalTranscriptScanResult {
  readonly messages: readonly string[];
  readonly newOffset: number;
  readonly bytesRead: number;
  readonly head: FileHeadFingerprint | null;
}

function sha256Buffer(data: Buffer): Buffer {
  return createHash("sha256").update(data).digest();
}

/**
 * Reads up to `maxBytes` from byte offset 0 of an already-opened file descriptor
 * and returns its SHA-256 fingerprint.
 */
function readHeadFingerprintFromFd(fd: number, maxBytes: number): FileHeadFingerprint {
  const limit = Math.max(0, Math.min(maxBytes, HEAD_FINGERPRINT_MAX_BYTES));
  if (limit === 0) {
    return { headLen: 0, headHash: sha256Buffer(Buffer.alloc(0)) };
  }
  const buf = Buffer.allocUnsafe(limit);
  let filled = 0;
  while (filled < limit) {
    const n = readSync(fd, buf, filled, limit - filled, filled);
    if (n === 0) break;
    filled += n;
  }
  return { headLen: filled, headHash: sha256Buffer(buf.subarray(0, filled)) };
}

/**
 * Lossless byte-level pre-filter that skips JSONL lines guaranteed not to
 * contain an owner-authored message before paying UTF-8 decode and JSON parsing cost.
 */
export function mayContainOwnerMessageLine(
  format: OwnerQuoteConversationFormat,
  line: Buffer,
): boolean {
  if (line.length === 0) return false;
  if (format === "agy") {
    return line.indexOf(AGY_USER_INPUT_MARKER) !== -1;
  }
  if (
    line.indexOf(CLAUDE_TYPE_USER_COMPACT) === -1 &&
    line.indexOf(CLAUDE_TYPE_USER_SPACED) === -1
  ) {
    return false;
  }
  // Unescaped JSON structure markers cannot appear inside string literals;
  // a tool_result array with no `"type":"text"` block anywhere cannot yield owner text.
  const isToolResultArray =
    line.indexOf(CLAUDE_TOOL_RESULT_MARKER) !== -1 &&
    (line.indexOf(CLAUDE_CONTENT_TOOL_ARR_1) !== -1 ||
      line.indexOf(CLAUDE_CONTENT_TOOL_ARR_2) !== -1);
  if (
    isToolResultArray &&
    line.indexOf(CLAUDE_TYPE_TEXT_COMPACT) === -1 &&
    line.indexOf(CLAUDE_TYPE_TEXT_SPACED) === -1
  ) {
    return false;
  }
  return true;
}

function processCandidateLine(
  format: OwnerQuoteConversationFormat,
  line: Buffer,
  messages: string[],
): void {
  if (!mayContainOwnerMessageLine(format, line)) return;
  const trimmed = line.toString("utf8").trim();
  if (trimmed.length === 0) return;
  const extracted = extractOwnerMessageFromLine(format, trimmed);
  if (extracted !== null) {
    messages.push(extracted);
  }
}

interface LineStreamState {
  pendingChunks: Buffer[];
  pendingBytes: number;
  consumedBytes: number;
  readonly headChunks: Buffer[];
  headCollected: number;
}

function collectHeadSlice(state: LineStreamState, slice: Buffer, captureHead: boolean): void {
  if (!captureHead || state.headCollected >= HEAD_FINGERPRINT_MAX_BYTES) return;
  const need = HEAD_FINGERPRINT_MAX_BYTES - state.headCollected;
  const take = slice.subarray(0, Math.min(slice.length, need));
  if (take.length > 0) {
    state.headChunks.push(Buffer.from(take));
    state.headCollected += take.length;
  }
}

function consumeChunkLines(
  format: OwnerQuoteConversationFormat,
  chunk: Buffer,
  state: LineStreamState,
  messages: string[],
): void {
  let cursor = 0;
  while (cursor < chunk.length) {
    const nl = chunk.indexOf(NEWLINE_BYTE, cursor);
    if (nl === -1) {
      const tail = Buffer.from(chunk.subarray(cursor));
      state.pendingChunks.push(tail);
      state.pendingBytes += tail.length;
      return;
    }
    const seg = chunk.subarray(cursor, nl);
    const fullLine =
      state.pendingChunks.length > 0
        ? Buffer.concat([...state.pendingChunks, seg])
        : seg;
    state.consumedBytes += state.pendingBytes + seg.length + 1;
    state.pendingChunks = [];
    state.pendingBytes = 0;
    processCandidateLine(format, fullLine, messages);
    cursor = nl + 1;
  }
}

/**
 * Streams a JSONL conversation file starting from `startOffset` up to `maxEndOffset`,
 * advancing `newOffset` only past complete newline-terminated lines.
 */
function scanTranscriptFileRange(params: {
  readonly fd: number;
  readonly format: OwnerQuoteConversationFormat;
  readonly startOffset: number;
  readonly fileSize: number;
  readonly captureHead: boolean;
}): IncrementalTranscriptScanResult {
  const { fd, format, startOffset, fileSize, captureHead } = params;
  if (startOffset >= fileSize) {
    const head = captureHead ? { headLen: 0, headHash: sha256Buffer(Buffer.alloc(0)) } : null;
    return { messages: [], newOffset: startOffset, bytesRead: 0, head };
  }
  const readBuf = Buffer.allocUnsafe(READ_CHUNK_BYTES);
  const messages: string[] = [];
  const state: LineStreamState = {
    pendingChunks: [],
    pendingBytes: 0,
    consumedBytes: 0,
    headChunks: [],
    headCollected: 0,
  };
  let position = startOffset;
  while (position < fileSize) {
    const toRead = Math.min(READ_CHUNK_BYTES, fileSize - position);
    const n = readSync(fd, readBuf, 0, toRead, position);
    if (n === 0) break;
    position += n;
    const slice = readBuf.subarray(0, n);
    collectHeadSlice(state, slice, captureHead);
    consumeChunkLines(format, slice, state, messages);
  }
  const head = captureHead
    ? {
        headLen: state.headCollected,
        headHash: sha256Buffer(Buffer.concat(state.headChunks)),
      }
    : null;
  return {
    messages,
    newOffset: startOffset + state.consumedBytes,
    bytesRead: state.consumedBytes,
    head,
  };
}

function withOpenedReadFd<T>(filePath: string, fn: (fd: number) => T): T {
  const fd = openSync(filePath, "r");
  try {
    return fn(fd);
  } finally {
    closeSync(fd);
  }
}

export interface TranscriptStatSnapshot {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly size: number;
  readonly mtimeNs: bigint;
}

export interface CachedTranscriptMeta {
  readonly format: number;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly size: number;
  readonly mtimeNs: bigint;
  readonly offset: number;
  readonly headLen: number;
  readonly headHash: Buffer;
}

export type TranscriptDiskUpdate =
  | { readonly kind: "missing" }
  | { readonly kind: "unchanged" }
  | {
      readonly kind: "write";
      readonly reindex: boolean;
      readonly st: TranscriptStatSnapshot;
      readonly offset: number;
      readonly head: FileHeadFingerprint;
      readonly messages: readonly string[];
      readonly bytesRead: number;
    };

export function toTranscriptStatSnapshot(
  st: { isFile(): boolean; dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint },
): TranscriptStatSnapshot | null {
  if (!st.isFile()) return null;
  const size = Number(st.size);
  return Number.isSafeInteger(size) && size >= 0
    ? { dev: st.dev, ino: st.ino, size, mtimeNs: st.mtimeNs }
    : null;
}

export function isTranscriptUnchanged(
  cached: CachedTranscriptMeta,
  formatCode: number,
  st: TranscriptStatSnapshot,
): boolean {
  return (
    cached.format === formatCode &&
    cached.dev === st.dev &&
    cached.ino === st.ino &&
    cached.size === st.size &&
    cached.mtimeNs === st.mtimeNs
  );
}

function tryReadIncrementalFromFd(params: {
  readonly fd: number;
  readonly format: OwnerQuoteConversationFormat;
  readonly st: TranscriptStatSnapshot;
  readonly cached: CachedTranscriptMeta;
}): TranscriptDiskUpdate | null {
  const { fd, format, st, cached } = params;
  const currentHead = readHeadFingerprintFromFd(fd, cached.headLen);
  if (currentHead.headLen !== cached.headLen || !currentHead.headHash.equals(cached.headHash)) {
    return null;
  }
  const scan = scanTranscriptFileRange({ fd, format, startOffset: cached.offset, fileSize: st.size, captureHead: false });
  const head: FileHeadFingerprint =
    cached.headLen < HEAD_FINGERPRINT_MAX_BYTES && st.size > cached.headLen
      ? readHeadFingerprintFromFd(fd, HEAD_FINGERPRINT_MAX_BYTES)
      : { headLen: cached.headLen, headHash: cached.headHash };
  return { kind: "write", reindex: false, st, offset: scan.newOffset, head, messages: scan.messages, bytesRead: scan.bytesRead };
}

/**
 * Reads either an incremental append or full reindex payload from disk while
 * classifying only transcript-filesystem errors as `transcript_unreadable`.
 */
export function readTranscriptDiskUpdate(params: {
  readonly filePath: string;
  readonly format: OwnerQuoteConversationFormat;
  readonly formatCode: number;
  readonly cached: CachedTranscriptMeta | undefined;
}): TranscriptDiskUpdate {
  const { filePath, format, formatCode, cached } = params;
  try {
    return withOpenedReadFd(filePath, (fd) => {
      const fdStat = toTranscriptStatSnapshot(fstatSync(fd, { bigint: true }));
      if (fdStat === null) return { kind: "unchanged" };
      if (cached !== undefined && isTranscriptUnchanged(cached, formatCode, fdStat)) {
        return { kind: "unchanged" };
      }
      if (
        cached !== undefined &&
        cached.format === formatCode &&
        cached.dev === fdStat.dev &&
        cached.ino === fdStat.ino &&
        cached.offset > 0 &&
        fdStat.size >= cached.offset
      ) {
        const inc = tryReadIncrementalFromFd({ fd, format, st: fdStat, cached });
        if (inc !== null) return inc;
      }
      const scan = scanTranscriptFileRange({ fd, format, startOffset: 0, fileSize: fdStat.size, captureHead: true });
      const head = scan.head ?? readHeadFingerprintFromFd(fd, HEAD_FINGERPRINT_MAX_BYTES);
      return { kind: "write", reindex: true, st: fdStat, offset: scan.newOffset, head, messages: scan.messages, bytesRead: scan.bytesRead };
    });
  } catch (err: unknown) {
    if (isMissingTranscriptPathError(err)) return { kind: "missing" };
    throw toTranscriptUnreadableError(err);
  }
}
