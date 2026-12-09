import {
  normalizeAndValidateTarPath,
  validateTarSymlinkTarget,
} from "./tar-path-rules.ts";
import { MAX_TAR_OCTAL_SIZE, TAR_BLOCK_SIZE } from "./tar-rules.ts";

const UTF8_ENCODER = new TextEncoder();

export interface TarWriteEntryHeader {
  readonly normalizedPath: string;
  readonly kind: "file" | "directory" | "symlink";
  readonly size: number;
  readonly mode: number;
  readonly linkTarget?: string;
}

export interface TarWriteBufferEntry {
  readonly path: string;
  readonly kind: "file" | "directory" | "symlink";
  readonly mode?: number;
  readonly content?: Uint8Array;
  readonly linkTarget?: string;
}

function concatUint8Arrays(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function encodePaxRecord(key: string, value: string): Uint8Array {
  const suffix = ` ${key}=${value}\n`;
  let len = UTF8_ENCODER.encode(suffix).length + 1;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = UTF8_ENCODER.encode(`${String(len)}${suffix}`);
    if (candidate.length === len) return candidate;
    len = candidate.length;
  }
  throw new Error(`Failed to compute PAX record length for key "${key}".`);
}

function splitUstarNameAndPrefix(
  normalizedPath: string,
): { readonly prefix: string; readonly name: string } | null {
  const fullBytes = UTF8_ENCODER.encode(normalizedPath);
  if (fullBytes.length <= 100) {
    return { prefix: "", name: normalizedPath };
  }
  if (fullBytes.length > 256) return null;
  let splitIdx = normalizedPath.lastIndexOf("/");
  while (splitIdx > 0) {
    const prefix = normalizedPath.slice(0, splitIdx);
    const name = normalizedPath.slice(splitIdx + 1);
    const prefixLen = UTF8_ENCODER.encode(prefix).length;
    const nameLen = UTF8_ENCODER.encode(name).length;
    if (prefixLen <= 155 && nameLen > 0 && nameLen <= 100) {
      return { prefix, name };
    }
    splitIdx = normalizedPath.lastIndexOf("/", splitIdx - 1);
  }
  return null;
}

function writeAsciiOctal(
  block: Uint8Array,
  offset: number,
  width: number,
  value: number,
): void {
  const digits = value.toString(8).padStart(width - 1, "0");
  if (digits.length > width - 1) {
    throw new Error(`Tar octal field overflow for value ${String(value)}.`);
  }
  block.set(UTF8_ENCODER.encode(`${digits}\0`), offset);
}

function buildCanonicalUstarBlock(params: {
  readonly name: string;
  readonly prefix: string;
  readonly mode: number;
  readonly size: number;
  readonly typeflag: "0" | "2" | "5" | "x";
  readonly linkname: string;
}): Uint8Array {
  const block = new Uint8Array(TAR_BLOCK_SIZE);
  block.set(UTF8_ENCODER.encode(params.name), 0);
  writeAsciiOctal(block, 100, 8, params.mode);
  writeAsciiOctal(block, 108, 8, 0);
  writeAsciiOctal(block, 116, 8, 0);
  writeAsciiOctal(block, 124, 12, params.size);
  writeAsciiOctal(block, 136, 12, 0);
  block.fill(0x20, 148, 156);
  block[156] = params.typeflag.charCodeAt(0);
  if (params.linkname.length > 0) {
    block.set(UTF8_ENCODER.encode(params.linkname), 157);
  }
  block.set(UTF8_ENCODER.encode("ustar\0"), 257);
  block.set(UTF8_ENCODER.encode("00"), 263);
  if (params.prefix.length > 0) {
    block.set(UTF8_ENCODER.encode(params.prefix), 345);
  }
  let sum = 0;
  for (const byte of block) sum += byte;
  block.set(UTF8_ENCODER.encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
  return block;
}

function normalizeCanonicalMode(
  kind: "file" | "directory" | "symlink",
  mode: number,
): number {
  if (kind === "directory") return 0o755;
  if (kind === "symlink") return 0o777;
  return (mode & 0o111) !== 0 ? 0o755 : 0o644;
}

function validateWriteEntry(entry: TarWriteEntryHeader): {
  readonly normalized: string;
  readonly linkTarget: string;
} {
  const norm = normalizeAndValidateTarPath(entry.normalizedPath, entry.kind);
  if (!norm.ok) throw new Error(norm.message);
  if ((entry.kind === "directory" || entry.kind === "symlink") && entry.size !== 0) {
    throw new Error(`Tar ${entry.kind} entry "${norm.normalized}" must have size 0.`);
  }
  if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > MAX_TAR_OCTAL_SIZE) {
    throw new Error(`Tar entry "${norm.normalized}" has invalid size ${String(entry.size)}.`);
  }
  const linkTarget = entry.kind === "symlink" ? (entry.linkTarget ?? "") : "";
  if (entry.kind === "symlink") {
    const symErr = validateTarSymlinkTarget(norm.normalized, linkTarget, new Set());
    if (symErr !== null) throw new Error(symErr.message);
  }
  return { normalized: norm.normalized, linkTarget };
}

export function encodeTarPadding(contentByteLength: number): Uint8Array {
  const rem = contentByteLength % TAR_BLOCK_SIZE;
  return rem === 0 ? new Uint8Array(0) : new Uint8Array(TAR_BLOCK_SIZE - rem);
}

export function encodeTarEndOfArchive(): Uint8Array {
  return new Uint8Array(TAR_BLOCK_SIZE * 2);
}

export function encodeTarEntryHeader(entry: TarWriteEntryHeader): Uint8Array {
  const { normalized, linkTarget } = validateWriteEntry(entry);
  const split = splitUstarNameAndPrefix(normalized);
  const linkFitsUstar = UTF8_ENCODER.encode(linkTarget).length <= 100;
  const paxRecords: Uint8Array[] = [];
  if (split === null) paxRecords.push(encodePaxRecord("path", normalized));
  if (entry.kind === "symlink" && !linkFitsUstar) {
    paxRecords.push(encodePaxRecord("linkpath", linkTarget));
  }

  const parts: Uint8Array[] = [];
  if (paxRecords.length > 0) {
    const paxPayload = concatUint8Arrays(paxRecords);
    parts.push(
      buildCanonicalUstarBlock({
        name: "PaxHeader/entry",
        prefix: "",
        mode: 0o644,
        size: paxPayload.length,
        typeflag: "x",
        linkname: "",
      }),
      paxPayload,
      encodeTarPadding(paxPayload.length),
    );
  }
  const typeflag = entry.kind === "file" ? "0" : entry.kind === "directory" ? "5" : "2";
  parts.push(
    buildCanonicalUstarBlock({
      name: split !== null ? split.name : "pax-entry",
      prefix: split !== null ? split.prefix : "",
      mode: normalizeCanonicalMode(entry.kind, entry.mode),
      size: entry.kind === "file" ? entry.size : 0,
      typeflag,
      linkname: entry.kind === "symlink" && linkFitsUstar ? linkTarget : "",
    }),
  );
  return concatUint8Arrays(parts);
}

export function encodeTarArchiveBuffer(
  entries: readonly TarWriteBufferEntry[],
): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const entry of entries) {
    const body = entry.kind === "file" ? (entry.content ?? new Uint8Array(0)) : new Uint8Array(0);
    const defaultMode =
      entry.kind === "directory" ? 0o755 : entry.kind === "symlink" ? 0o777 : 0o644;
    parts.push(
      encodeTarEntryHeader({
        normalizedPath: entry.path,
        kind: entry.kind,
        size: body.length,
        mode: entry.mode ?? defaultMode,
        ...(entry.linkTarget !== undefined ? { linkTarget: entry.linkTarget } : {}),
      }),
    );
    if (body.length > 0) {
      parts.push(body, encodeTarPadding(body.length));
    }
  }
  parts.push(encodeTarEndOfArchive());
  return concatUint8Arrays(parts);
}
