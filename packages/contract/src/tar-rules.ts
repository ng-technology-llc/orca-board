export const TAR_BLOCK_SIZE = 512;
export const MAX_TAR_METADATA_BYTES = 1024 * 1024;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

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
  size?: number;
}

export function isZeroTarBlock(block: Uint8Array): boolean {
  for (const byte of block) {
    if (byte !== 0) return false;
  }
  return true;
}

export function decodeTarCString(slice: Uint8Array): string | null {
  const nul = slice.indexOf(0);
  const view = nul === -1 ? slice : slice.subarray(0, nul);
  try {
    return UTF8_DECODER.decode(view);
  } catch (err: unknown) {
    if (err instanceof TypeError) return null;
    throw err;
  }
}

export function parseTarOctal(slice: Uint8Array): number | null {
  if ((slice[0] ?? 0) === 0x80) {
    let val = 0;
    for (let i = 1; i < slice.length; i += 1) {
      val = val * 256 + (slice[i] ?? 0);
    }
    return Number.isSafeInteger(val) ? val : null;
  }
  const text = decodeTarCString(slice)?.trim() ?? "";
  if (text.length === 0) return 0;
  if (!/^[0-7]+$/u.test(text)) return null;
  const parsed = Number.parseInt(text, 8);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function verifyTarHeaderChecksum(block: Uint8Array): boolean {
  const expected = parseTarOctal(block.subarray(148, 156));
  if (expected === null) return false;
  let unsignedSum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    unsignedSum += i >= 148 && i < 156 ? 0x20 : (block[i] ?? 0);
  }
  return unsignedSum === expected;
}

function applySinglePaxRecord(
  body: string,
  isGlobal: boolean,
  target: PendingTarOverrides,
): TarInspectFailure | null {
  const eqIdx = body.indexOf("=");
  if (eqIdx === -1) return null;
  const key = body.slice(0, eqIdx);
  const val = body.slice(eqIdx + 1);
  if (isGlobal && (key === "path" || key === "linkpath" || key === "size")) {
    return {
      ok: false,
      code: "TAR_MALFORMED",
      message: `Disallowed PAX global header key "${key}".`,
    };
  }
  if (isGlobal) return null;
  if (key === "path") target.path = val;
  if (key === "linkpath") target.linkpath = val;
  if (key === "size") {
    if (!/^[0-9]+$/u.test(val)) {
      return { ok: false, code: "TAR_MALFORMED", message: "Invalid PAX size." };
    }
    target.size = Number.parseInt(val, 10);
  }
  return null;
}

export function parsePaxRecords(
  payload: Uint8Array,
  isGlobal: boolean,
  target: PendingTarOverrides,
): TarInspectFailure | null {
  let offset = 0;
  while (offset < payload.length) {
    const spaceIdx = payload.indexOf(0x20, offset);
    if (spaceIdx === -1) {
      return { ok: false, code: "TAR_MALFORMED", message: "Invalid PAX header record." };
    }
    const lenStr = decodeTarCString(payload.subarray(offset, spaceIdx));
    if (lenStr === null || !/^[1-9][0-9]*$/u.test(lenStr)) {
      return { ok: false, code: "TAR_MALFORMED", message: "Invalid PAX record length." };
    }
    const recLen = Number.parseInt(lenStr, 10);
    if (offset + recLen > payload.length || payload[offset + recLen - 1] !== 0x0a) {
      return { ok: false, code: "TAR_MALFORMED", message: "Truncated PAX record." };
    }
    const body = decodeTarCString(payload.subarray(spaceIdx + 1, offset + recLen - 1));
    offset += recLen;
    if (body === null) {
      return { ok: false, code: "TAR_MALFORMED", message: "Non-UTF-8 PAX record." };
    }
    const recErr = applySinglePaxRecord(body, isGlobal, target);
    if (recErr !== null) return recErr;
  }
  return null;
}

export function normalizeAndValidateTarPath(
  rawPath: string,
  kind: "file" | "directory" | "symlink",
): { readonly ok: true; readonly normalized: string } | TarInspectFailure {
  if (rawPath.length === 0 || rawPath.includes("\0") || rawPath.includes("\\")) {
    return {
      ok: false,
      code: "TAR_PATH_UNSAFE",
      path: rawPath,
      message: `Unsafe tar entry path "${rawPath}".`,
    };
  }
  if (rawPath.startsWith("/")) {
    return {
      ok: false,
      code: "TAR_PATH_UNSAFE",
      path: rawPath,
      message: `Absolute tar entry path "${rawPath}" is forbidden.`,
    };
  }
  const cleanSegments: string[] = [];
  for (const segment of rawPath.split("/")) {
    if (segment === "..") {
      return {
        ok: false,
        code: "TAR_PATH_UNSAFE",
        path: rawPath,
        message: `Parent traversal ".." in tar entry path "${rawPath}" is forbidden.`,
      };
    }
    if (segment.length > 0 && segment !== ".") {
      cleanSegments.push(segment);
    }
  }
  if (cleanSegments.length === 0) {
    return kind === "directory"
      ? { ok: true, normalized: "." }
      : {
          ok: false,
          code: "TAR_PATH_UNSAFE",
          path: rawPath,
          message: `Non-directory tar entry cannot target root "${rawPath}".`,
        };
  }
  return { ok: true, normalized: cleanSegments.join("/") };
}

export function validateTarSymlinkTarget(
  normalizedPath: string,
  linkTarget: string,
): TarInspectFailure | null {
  if (
    linkTarget.length === 0 ||
    linkTarget.includes("\0") ||
    linkTarget.includes("\\") ||
    linkTarget.startsWith("/")
  ) {
    return {
      ok: false,
      code: "TAR_SYMLINK_ESCAPE",
      path: normalizedPath,
      message: `Unsafe symlink target "${linkTarget}" for "${normalizedPath}".`,
    };
  }
  const stack = normalizedPath.split("/").slice(0, -1);
  for (const seg of linkTarget.split("/")) {
    if (seg.length === 0 || seg === ".") continue;
    if (seg === "..") {
      if (stack.length === 0) {
        return {
          ok: false,
          code: "TAR_SYMLINK_ESCAPE",
          path: normalizedPath,
          message: `Symlink "${normalizedPath}" -> "${linkTarget}" escapes archive root.`,
        };
      }
      stack.pop();
      continue;
    }
    stack.push(seg);
  }
  return null;
}

function checkAncestorSymlinks(
  normalizedPath: string,
  symlinkPaths: ReadonlySet<string>,
): TarInspectFailure | null {
  if (normalizedPath === ".") return null;
  const parts = normalizedPath.split("/");
  let prefix = "";
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i];
    if (part === undefined) continue;
    prefix = prefix.length === 0 ? part : `${prefix}/${part}`;
    if (symlinkPaths.has(prefix)) {
      return {
        ok: false,
        code: "TAR_SYMLINK_TRAVERSAL",
        path: normalizedPath,
        message: `Tar entry "${normalizedPath}" traverses through symlink "${prefix}".`,
      };
    }
  }
  return null;
}

export function checkTarSymlinkTraversal(
  normalizedPath: string,
  kind: "file" | "directory" | "symlink",
  seenPaths: ReadonlySet<string>,
  symlinkPaths: ReadonlySet<string>,
): TarInspectFailure | null {
  const ancestorErr = checkAncestorSymlinks(normalizedPath, symlinkPaths);
  if (ancestorErr !== null) return ancestorErr;
  if (kind !== "symlink") return null;
  const asDirPrefix = `${normalizedPath}/`;
  for (const prev of seenPaths) {
    if (prev.startsWith(asDirPrefix)) {
      return {
        ok: false,
        code: "TAR_SYMLINK_TRAVERSAL",
        path: normalizedPath,
        message: `Symlink "${normalizedPath}" conflicts with existing child entry "${prev}".`,
      };
    }
  }
  return null;
}

export function extractTarHeaderStrings(block: Uint8Array): {
  readonly rawName: string;
  readonly rawLink: string;
} | null {
  const name = decodeTarCString(block.subarray(0, 100));
  const link = decodeTarCString(block.subarray(157, 257));
  const magic = decodeTarCString(block.subarray(257, 263));
  const prefix =
    magic !== null && magic.startsWith("ustar")
      ? decodeTarCString(block.subarray(345, 500))
      : "";
  if (name === null || link === null || prefix === null) return null;
  const rawName = prefix.length > 0 ? `${prefix}/${name}` : name;
  return { rawName, rawLink: link };
}
