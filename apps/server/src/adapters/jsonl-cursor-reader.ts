import { createHash } from "node:crypto";
import type { FileSliceReaderPort } from "./local-file-slice-reader.ts";

const FINGERPRINT_WINDOW_BYTES = 4096;
const MAX_JSONL_LINE_BYTES = 8 * 1024 * 1024;
const DEFAULT_INCREMENTAL_READ_BYTES = 2 * 1024 * 1024;

export interface JsonlTailCursor {
  readonly inode: string;
  readonly byteOffset: number;
  readonly fingerprintHex: string;
  readonly fingerprintLength: number;
}

export interface JsonlLineSlice {
  readonly text: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly oversized: boolean;
}

export interface IncrementalJsonlResult {
  readonly exists: boolean;
  readonly rotated: boolean;
  readonly lines: readonly JsonlLineSlice[];
  readonly nextCursor: JsonlTailCursor | null;
  readonly fileSizeBytes: number;
}

export interface BackwardJsonlChunk {
  readonly exists: boolean;
  readonly inode: string;
  readonly fileSizeBytes: number;
  readonly chunkStartOffset: number;
  readonly chunkEndOffset: number;
  readonly lines: readonly JsonlLineSlice[];
}

function sha256BufferHex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function stripTrailingCr(buf: Buffer): Buffer {
  return buf.length > 0 && buf[buf.length - 1] === 0x0d
    ? buf.subarray(0, buf.length - 1)
    : buf;
}

/**
 * Splits a raw byte buffer strictly on LF (`0x0A`) boundaries so Unicode line
 * separators (U+2028/U+2029) inside JSON strings are never misinterpreted as
 * newlines, and any trailing partial line (without LF) is left unconsumed.
 */
export function splitCompleteLinesFromBuffer(
  buf: Buffer,
  baseOffset: number,
): { readonly lines: readonly JsonlLineSlice[]; readonly consumedBytes: number } {
  const lines: JsonlLineSlice[] = [];
  let lineStart = 0;
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] !== 0x0a) continue;
    const rawLine = stripTrailingCr(buf.subarray(lineStart, i));
    const startOffset = baseOffset + lineStart;
    const endOffset = baseOffset + i + 1;
    lines.push(
      rawLine.length > MAX_JSONL_LINE_BYTES
        ? { text: "", startOffset, endOffset, oversized: true }
        : { text: rawLine.toString("utf8"), startOffset, endOffset, oversized: false },
    );
    lineStart = i + 1;
  }
  return { lines, consumedBytes: lineStart };
}

async function computeFingerprintAt(
  reader: FileSliceReaderPort,
  filePath: string,
  byteOffset: number,
): Promise<{ readonly hex: string; readonly length: number } | null> {
  if (byteOffset <= 0) {
    return { hex: "", length: 0 };
  }
  const winLen = Math.min(FINGERPRINT_WINDOW_BYTES, byteOffset);
  const slice = await reader.readRange(filePath, byteOffset - winLen, winLen);
  if (!slice.exists || slice.bytes.length !== winLen) {
    return null;
  }
  return { hex: sha256BufferHex(slice.bytes), length: winLen };
}

async function detectRotation(
  reader: FileSliceReaderPort,
  filePath: string,
  prev: JsonlTailCursor,
  inode: string,
  sizeBytes: number,
): Promise<boolean> {
  if (prev.inode !== inode || sizeBytes < prev.byteOffset) {
    return true;
  }
  if (prev.byteOffset === 0 || prev.fingerprintLength === 0) {
    return false;
  }
  const check = await computeFingerprintAt(reader, filePath, prev.byteOffset);
  return check === null || check.hex !== prev.fingerprintHex;
}

async function resolveIncrementalStart(
  reader: FileSliceReaderPort,
  filePath: string,
  prevCursor: JsonlTailCursor | null,
  inode: string,
  sizeBytes: number,
): Promise<{ readonly startOffset: number; readonly rotated: boolean }> {
  if (prevCursor === null) {
    return { startOffset: 0, rotated: false };
  }
  const rotated = await detectRotation(reader, filePath, prevCursor, inode, sizeBytes);
  return { startOffset: rotated ? 0 : prevCursor.byteOffset, rotated };
}

export async function readIncrementalJsonl(
  reader: FileSliceReaderPort,
  filePath: string,
  prevCursor: JsonlTailCursor | null,
  maxBytes = DEFAULT_INCREMENTAL_READ_BYTES,
): Promise<IncrementalJsonlResult> {
  const info = await reader.statFile(filePath);
  if (!info.exists) {
    return { exists: false, rotated: prevCursor !== null, lines: [], nextCursor: null, fileSizeBytes: 0 };
  }
  const { startOffset, rotated } = await resolveIncrementalStart(
    reader, filePath, prevCursor, info.inode, info.sizeBytes,
  );
  if (startOffset >= info.sizeBytes) {
    const cursor: JsonlTailCursor =
      prevCursor !== null && !rotated
        ? prevCursor
        : { inode: info.inode, byteOffset: 0, fingerprintHex: "", fingerprintLength: 0 };
    return { exists: true, rotated, lines: [], nextCursor: cursor, fileSizeBytes: info.sizeBytes };
  }
  const range = await reader.readRange(filePath, startOffset, maxBytes);
  if (!range.exists) {
    return { exists: false, rotated: true, lines: [], nextCursor: null, fileSizeBytes: 0 };
  }
  const { lines, consumedBytes } = splitCompleteLinesFromBuffer(range.bytes, range.offsetBytes);
  const nextOffset = range.offsetBytes + consumedBytes;
  const fp = await computeFingerprintAt(reader, filePath, nextOffset);
  return {
    exists: true,
    rotated,
    lines,
    nextCursor: {
      inode: range.inode,
      byteOffset: nextOffset,
      fingerprintHex: fp?.hex ?? "",
      fingerprintLength: fp?.length ?? 0,
    },
    fileSizeBytes: range.sizeBytes,
  };
}

function alignBackwardChunkBuffer(
  rawStart: number,
  offsetBytes: number,
  bytes: Buffer,
): { readonly alignedStart: number; readonly alignedBuf: Buffer } | null {
  if (rawStart === 0) {
    return { alignedStart: offsetBytes, alignedBuf: bytes };
  }
  const firstNl = bytes.indexOf(0x0a);
  if (firstNl < 0) {
    return null;
  }
  return {
    alignedStart: offsetBytes + firstNl + 1,
    alignedBuf: bytes.subarray(firstNl + 1),
  };
}

export async function readBackwardJsonlChunk(
  reader: FileSliceReaderPort,
  filePath: string,
  endByteOffset: number | null,
  chunkBytes: number,
): Promise<BackwardJsonlChunk> {
  const info = await reader.statFile(filePath);
  if (!info.exists) {
    return { exists: false, inode: "", fileSizeBytes: 0, chunkStartOffset: 0, chunkEndOffset: 0, lines: [] };
  }
  const clampedEnd =
    endByteOffset === null
      ? info.sizeBytes
      : Math.max(0, Math.min(info.sizeBytes, Math.floor(endByteOffset)));
  if (clampedEnd === 0) {
    return { exists: true, inode: info.inode, fileSizeBytes: info.sizeBytes, chunkStartOffset: 0, chunkEndOffset: 0, lines: [] };
  }
  const rawStart = Math.max(0, clampedEnd - Math.max(1024, chunkBytes));
  const range = await reader.readRange(filePath, rawStart, clampedEnd - rawStart);
  if (!range.exists) {
    return { exists: false, inode: "", fileSizeBytes: 0, chunkStartOffset: 0, chunkEndOffset: 0, lines: [] };
  }
  const aligned = alignBackwardChunkBuffer(rawStart, range.offsetBytes, range.bytes);
  if (aligned === null) {
    return { exists: true, inode: range.inode, fileSizeBytes: range.sizeBytes, chunkStartOffset: rawStart, chunkEndOffset: clampedEnd, lines: [] };
  }
  const { lines } = splitCompleteLinesFromBuffer(aligned.alignedBuf, aligned.alignedStart);
  const actualEnd = lines.length > 0 ? (lines[lines.length - 1]?.endOffset ?? aligned.alignedStart) : aligned.alignedStart;
  return {
    exists: true,
    inode: range.inode,
    fileSizeBytes: range.sizeBytes,
    chunkStartOffset: aligned.alignedStart,
    chunkEndOffset: actualEnd,
    lines,
  };
}
