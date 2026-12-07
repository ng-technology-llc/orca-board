import type { ScanSourceLine } from "./types.ts";

export type DetectedTextEncoding =
  | "utf16le-bom"
  | "utf16be-bom"
  | "utf16le-nobom"
  | "utf16be-nobom"
  | "utf8";

const ENCODING_SAMPLE_BYTES = 4096;

function toBufferView(bytes: Uint8Array): Buffer {
  return Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * Checks the entire byte buffer for any NUL (0x00) byte.
 */
export function detectBinaryBytes(bytes: Uint8Array): boolean {
  return toBufferView(bytes).includes(0);
}

function classifyNoBomUtf16(bytes: Uint8Array): DetectedTextEncoding {
  const sampleLen = Math.min(bytes.length, ENCODING_SAMPLE_BYTES);
  const pairCount = Math.floor(sampleLen / 2);
  if (pairCount === 0) return "utf8";

  let evenNuls = 0;
  let oddNuls = 0;
  for (let i = 0; i < pairCount * 2; i += 2) {
    if (bytes[i] === 0) evenNuls += 1;
    if (bytes[i + 1] === 0) oddNuls += 1;
  }
  const evenRatio = evenNuls / pairCount;
  const oddRatio = oddNuls / pairCount;
  if (oddRatio >= 0.3 && evenRatio <= 0.05) return "utf16le-nobom";
  if (evenRatio >= 0.3 && oddRatio <= 0.05) return "utf16be-nobom";
  return "utf8";
}

/**
 * Detects UTF-16LE/UTF-16BE (with or without BOM) vs UTF-8.
 */
export function detectTextEncoding(bytes: Uint8Array): DetectedTextEncoding {
  if (bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf16le-bom";
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf16be-bom";
  }
  if (bytes.length < 4 || !detectBinaryBytes(bytes)) {
    return "utf8";
  }
  return classifyNoBomUtf16(bytes);
}

function decodeUtf16Be(buf: Buffer): string {
  const evenLen = buf.length - (buf.length % 2);
  if (evenLen <= 0) return "";
  const copy = Buffer.from(buf.subarray(0, evenLen));
  copy.swap16();
  return copy.toString("utf16le");
}

function stripLeadingUtf8Bom(text: string): string {
  return text.startsWith("\ufeff") ? text.slice(1) : text;
}

function splitTextToLines(
  text: string,
  formatLine: (lineNumber: number) => string,
): ScanSourceLine[] {
  if (text.length === 0) return [];
  const trimmed = text.endsWith("\n") ? text.slice(0, -1) : text;
  const rawLines = trimmed.split("\n");
  return rawLines.map((line, idx) => ({
    location: formatLine(idx + 1),
    text: line.endsWith("\r") ? line.slice(0, -1) : line,
  }));
}

function decodeByEncoding(buf: Buffer, encoding: DetectedTextEncoding): string {
  switch (encoding) {
    case "utf16le-bom":
      return buf.subarray(2).toString("utf16le");
    case "utf16be-bom":
      return decodeUtf16Be(buf.subarray(2));
    case "utf16le-nobom":
      return buf.toString("utf16le");
    case "utf16be-nobom":
      return decodeUtf16Be(buf);
    case "utf8":
      return stripLeadingUtf8Bom(buf.toString("utf8"));
  }
}

/**
 * Decodes raw file bytes (UTF-8, UTF-16LE/BE with or without BOM, or binary with NUL)
 * into scan lines. For UTF-16 inputs, also appends the raw UTF-8 view so a forged
 * UTF-16 BOM prepended to UTF-8 secrets cannot evade scanning.
 */
export function decodeBytesToScanLines(
  bytes: Uint8Array,
  locationPrefix: string,
  options?: {
    readonly formatLine?: (lineNumber: number) => string;
  },
): readonly ScanSourceLine[] {
  if (bytes.length === 0) return [];
  const formatLine =
    options?.formatLine ?? ((line: number) => `${locationPrefix} line ${String(line)}`);
  const buf = toBufferView(bytes);
  const encoding = detectTextEncoding(bytes);
  const primaryText = decodeByEncoding(buf, encoding);
  const lines = splitTextToLines(primaryText, formatLine);

  if (encoding !== "utf8") {
    const rawFallbackText = stripLeadingUtf8Bom(buf.toString("utf8"));
    if (rawFallbackText !== primaryText && rawFallbackText.length > 0) {
      lines.push(...splitTextToLines(rawFallbackText, formatLine));
    }
  }
  return lines;
}
