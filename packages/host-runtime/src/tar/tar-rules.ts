export const TAR_BLOCK_SIZE = 512;
export const MAX_TAR_METADATA_BYTES = 1024 * 1024;
export const MAX_TAR_OCTAL_SIZE = 0o77777777777;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });
const ALLOWED_PAX_KEYS = new Set<string>(["path", "linkpath"]);

export type TarInspectErrorCode =
  | "TAR_MALFORMED"
  | "TAR_PATH_UNSAFE"
  | "TAR_UNSUPPORTED_TYPE"
  | "TAR_DUPLICATE_ENTRY"
  | "TAR_SYMLINK_ESCAPE"
  | "TAR_SYMLINK_TRAVERSAL";

export interface InspectedTarEntry {
  readonly normalizedPath: string;
  readonly kind: "file" | "directory" | "symlink";
  readonly size: number;
  readonly mode: number;
  readonly linkTarget?: string;
}

export type TarInspectFailure = {
  readonly ok: false;
  readonly code: TarInspectErrorCode;
  readonly path?: string;
  readonly message: string;
};

export type TarInspectResult =
  | { readonly ok: true; readonly entries: readonly InspectedTarEntry[] }
  | TarInspectFailure;

export interface PendingTarOverrides {
  path?: string;
  linkpath?: string;
}

export interface ParsedUstarHeader {
  readonly rawName: string;
  readonly rawLink: string;
  readonly typeflag: string;
  readonly mode: number;
  readonly size: number;
}

export function isZeroTarBlock(block: Uint8Array): boolean {
  for (const byte of block) {
    if (byte !== 0) return false;
  }
  return true;
}

function decodeTarCString(slice: Uint8Array): string | null {
  const nul = slice.indexOf(0);
  const view = nul === -1 ? slice : slice.subarray(0, nul);
  try {
    return UTF8_DECODER.decode(view);
  } catch (err: unknown) {
    if (err instanceof TypeError) return null;
    throw err;
  }
}

function parseTarStrictOctal(slice: Uint8Array): number | null {
  const text = decodeTarCString(slice)?.trim() ?? "";
  if (text.length === 0) return 0;
  if (!/^[0-7]+$/u.test(text)) return null;
  const parsed = Number.parseInt(text, 8);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function verifyTarHeaderChecksum(block: Uint8Array): boolean {
  const expected = parseTarStrictOctal(block.subarray(148, 156));
  if (expected === null) return false;
  let unsignedSum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    unsignedSum += i >= 148 && i < 156 ? 0x20 : (block[i] ?? 0);
  }
  return unsignedSum === expected;
}

function isStrictUstarMagicAndVersion(block: Uint8Array): boolean {
  return (
    block[257] === 0x75 &&
    block[258] === 0x73 &&
    block[259] === 0x74 &&
    block[260] === 0x61 &&
    block[261] === 0x72 &&
    block[262] === 0x00 &&
    block[263] === 0x30 &&
    block[264] === 0x30
  );
}

function malformed(message: string): TarInspectFailure {
  return { ok: false, code: "TAR_MALFORMED", message };
}

function validateFixedUstarFields(block: Uint8Array): TarInspectFailure | null {
  const uid = parseTarStrictOctal(block.subarray(108, 116));
  const gid = parseTarStrictOctal(block.subarray(116, 124));
  const mtime = parseTarStrictOctal(block.subarray(136, 148));
  const devMajor = parseTarStrictOctal(block.subarray(329, 337));
  const devMinor = parseTarStrictOctal(block.subarray(337, 345));
  const uname = decodeTarCString(block.subarray(265, 297));
  const gname = decodeTarCString(block.subarray(297, 329));
  if (
    uid !== 0 ||
    gid !== 0 ||
    mtime !== 0 ||
    devMajor !== 0 ||
    devMinor !== 0 ||
    uname !== "" ||
    gname !== ""
  ) {
    return malformed("Tar header contains non-canonical fixed ustar fields.");
  }
  return null;
}

export function parseAndValidateUstarHeader(
  block: Uint8Array,
): { readonly ok: true; readonly header: ParsedUstarHeader } | TarInspectFailure {
  if (!verifyTarHeaderChecksum(block)) {
    return malformed("Invalid tar header checksum.");
  }
  if (!isStrictUstarMagicAndVersion(block)) {
    return malformed("Non-ustar tar header magic or version is forbidden.");
  }
  const fixedErr = validateFixedUstarFields(block);
  if (fixedErr !== null) return fixedErr;
  const mode = parseTarStrictOctal(block.subarray(100, 108));
  const size = parseTarStrictOctal(block.subarray(124, 136));
  if (mode === null || (mode & ~0o777) !== 0) {
    return malformed("Invalid or special-bit tar entry mode.");
  }
  if (size === null || size < 0 || size > MAX_TAR_OCTAL_SIZE) {
    return malformed("Invalid tar entry size.");
  }
  const name = decodeTarCString(block.subarray(0, 100));
  const rawLink = decodeTarCString(block.subarray(157, 257));
  const prefix = decodeTarCString(block.subarray(345, 500));
  if (name === null || rawLink === null || prefix === null) {
    return malformed("Non-UTF-8 tar header fields.");
  }
  const rawName = prefix.length > 0 ? `${prefix}/${name}` : name;
  const typeflag = String.fromCharCode(block[156] ?? 0);
  return { ok: true, header: { rawName, rawLink, typeflag, mode, size } };
}

function applyStrictPaxRecord(
  body: string,
  target: PendingTarOverrides,
): TarInspectFailure | null {
  const eqIdx = body.indexOf("=");
  if (eqIdx <= 0) return malformed("Malformed PAX record without key=value.");
  const key = body.slice(0, eqIdx);
  const val = body.slice(eqIdx + 1);
  if (!ALLOWED_PAX_KEYS.has(key)) {
    return malformed(`Disallowed PAX header key "${key}".`);
  }
  if (val.length === 0) return malformed(`Empty PAX value for key "${key}".`);
  if (key === "path") {
    if (target.path !== undefined) return malformed("Duplicate PAX path key.");
    target.path = val;
  } else if (key === "linkpath") {
    if (target.linkpath !== undefined) return malformed("Duplicate PAX linkpath key.");
    target.linkpath = val;
  }
  return null;
}

export function parseStrictPaxRecords(
  payload: Uint8Array,
): { readonly ok: true; readonly overrides: PendingTarOverrides } | TarInspectFailure {
  if (payload.length === 0) return malformed("Empty PAX metadata payload.");
  const overrides: PendingTarOverrides = {};
  let offset = 0;
  while (offset < payload.length) {
    const spaceIdx = payload.indexOf(0x20, offset);
    if (spaceIdx === -1) return malformed("Invalid PAX header record.");
    const lenStr = decodeTarCString(payload.subarray(offset, spaceIdx));
    if (lenStr === null || !/^[1-9][0-9]*$/u.test(lenStr)) {
      return malformed("Invalid PAX record length.");
    }
    const recLen = Number.parseInt(lenStr, 10);
    if (
      recLen <= spaceIdx - offset + 2 ||
      offset + recLen > payload.length ||
      payload[offset + recLen - 1] !== 0x0a
    ) {
      return malformed("Truncated or invalid PAX record.");
    }
    const body = decodeTarCString(payload.subarray(spaceIdx + 1, offset + recLen - 1));
    offset += recLen;
    if (body === null) return malformed("Non-UTF-8 PAX record.");
    const err = applyStrictPaxRecord(body, overrides);
    if (err !== null) return err;
  }
  return { ok: true, overrides };
}
