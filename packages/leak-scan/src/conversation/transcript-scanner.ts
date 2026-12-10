import { createHash } from "node:crypto";
import { closeSync, openSync, readSync } from "node:fs";
import {
  extractOwnerMessageFromLine,
  type OwnerQuoteConversationFormat,
} from "../leak-guard/owner-quote-conversation.ts";

export const HEAD_FINGERPRINT_MAX_BYTES = 4096;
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

export interface IncrementalTranscriptScanResult {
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
export function readHeadFingerprintFromFd(fd: number, maxBytes: number): FileHeadFingerprint {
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
export function scanTranscriptFileRange(params: {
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

/**
 * Convenience wrapper that opens a file, runs a callback with its descriptor,
 * and always closes the descriptor.
 */
export function withOpenedReadFd<T>(filePath: string, fn: (fd: number) => T): T {
  const fd = openSync(filePath, "r");
  try {
    return fn(fd);
  } finally {
    closeSync(fd);
  }
}
