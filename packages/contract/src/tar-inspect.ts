import {
  MAX_TAR_METADATA_BYTES,
  TAR_BLOCK_SIZE,
  checkTarSymlinkTraversal,
  decodeTarCString,
  extractTarHeaderStrings,
  isZeroTarBlock,
  normalizeAndValidateTarPath,
  parsePaxRecords,
  parseTarOctal,
  validateTarSymlinkTarget,
  verifyTarHeaderChecksum,
  type InspectedTarEntry,
  type PendingTarOverrides,
  type TarInspectErrorCode,
  type TarInspectFailure,
  type TarInspectResult,
} from "./tar-rules.ts";

export type {
  InspectedTarEntry,
  TarInspectErrorCode,
  TarInspectFailure,
  TarInspectResult,
};

export interface TarEntryInspector {
  push(chunk: Uint8Array): void;
  finish(): TarInspectResult;
}

interface InspectorState {
  readonly entries: InspectedTarEntry[];
  readonly seenPaths: Set<string>;
  readonly symlinkPaths: Set<string>;
  pending: PendingTarOverrides;
  failure: TarInspectFailure | null;
  remainder: Uint8Array;
  skipBytes: number;
  captureKind: "x" | "g" | "L" | "K" | null;
  captureRemaining: number;
  captureChunks: Uint8Array[];
  sawEndOfArchive: boolean;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function mergeChunks(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

function classifyRegularTypeflag(
  flag: string,
): "file" | "directory" | "symlink" | null {
  if (flag === "0" || flag === "\0") return "file";
  if (flag === "5") return "directory";
  if (flag === "2") return "symlink";
  return null;
}

function finalizeMetadataPayload(state: InspectorState): void {
  const merged = mergeChunks(state.captureChunks);
  const kind = state.captureKind;
  state.captureKind = null;
  state.captureChunks = [];
  if (kind === "x" || kind === "g") {
    const err = parsePaxRecords(merged, kind === "g", state.pending);
    if (err !== null && state.failure === null) state.failure = err;
    return;
  }
  const text = decodeTarCString(merged);
  if (text === null) {
    state.failure ??= {
      ok: false,
      code: "TAR_MALFORMED",
      message: "Non-UTF-8 GNU long header.",
    };
    return;
  }
  if (kind === "L") state.pending.path = text;
  if (kind === "K") state.pending.linkpath = text;
}

function validateNormalizedRegularEntry(
  state: InspectorState,
  normalized: string,
  kind: "file" | "directory" | "symlink",
  rawLink: string,
): TarInspectFailure | null {
  if (state.seenPaths.has(normalized)) {
    return {
      ok: false,
      code: "TAR_DUPLICATE_ENTRY",
      path: normalized,
      message: `Duplicate normalized tar entry "${normalized}".`,
    };
  }
  const travErr = checkTarSymlinkTraversal(
    normalized,
    kind,
    state.seenPaths,
    state.symlinkPaths,
  );
  if (travErr !== null) return travErr;
  if (kind === "symlink") {
    return validateTarSymlinkTarget(normalized, rawLink);
  }
  return null;
}

function registerRegularEntry(
  state: InspectorState,
  flag: string,
  size: number,
  block: Uint8Array,
): void {
  const kind = classifyRegularTypeflag(flag);
  const strings = extractTarHeaderStrings(block);
  const rawPath = state.pending.path ?? strings?.rawName ?? "";
  const rawLink = state.pending.linkpath ?? strings?.rawLink ?? "";
  state.pending = {};
  if (kind === null) {
    state.failure = {
      ok: false,
      code: "TAR_UNSUPPORTED_TYPE",
      path: rawPath,
      message: `Unsupported tar entry type "${flag}" for "${rawPath}".`,
    };
    return;
  }
  if (strings === null) {
    state.failure = {
      ok: false,
      code: "TAR_MALFORMED",
      message: "Non-UTF-8 tar header fields.",
    };
    return;
  }
  const norm = normalizeAndValidateTarPath(rawPath, kind);
  if (!norm.ok) {
    state.failure = norm;
    return;
  }
  const entryErr = validateNormalizedRegularEntry(state, norm.normalized, kind, rawLink);
  if (entryErr !== null) {
    state.failure = entryErr;
    return;
  }
  if (kind === "symlink") state.symlinkPaths.add(norm.normalized);
  state.seenPaths.add(norm.normalized);
  state.entries.push({
    normalizedPath: norm.normalized,
    kind,
    size,
    ...(kind === "symlink" ? { linkTarget: rawLink } : {}),
  });
}

function processHeaderBlock(state: InspectorState, block: Uint8Array): void {
  if (isZeroTarBlock(block)) {
    state.sawEndOfArchive = true;
    return;
  }
  if (state.sawEndOfArchive) {
    state.failure = {
      ok: false,
      code: "TAR_MALFORMED",
      message: "Unexpected non-zero tar entry after end-of-archive zero block.",
    };
    return;
  }
  if (!verifyTarHeaderChecksum(block)) {
    state.failure = {
      ok: false,
      code: "TAR_MALFORMED",
      message: "Invalid tar header checksum.",
    };
    return;
  }
  const flag = String.fromCharCode(block[156] ?? 0);
  const size = state.pending.size ?? parseTarOctal(block.subarray(124, 136));
  if (size === null || size < 0) {
    state.failure = {
      ok: false,
      code: "TAR_MALFORMED",
      message: "Invalid tar entry size.",
    };
    return;
  }
  const paddedSize = Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
  if (flag === "x" || flag === "g" || flag === "L" || flag === "K") {
    if (size > MAX_TAR_METADATA_BYTES) {
      state.failure = {
        ok: false,
        code: "TAR_MALFORMED",
        message: "Oversized tar metadata header.",
      };
      return;
    }
    state.captureKind = flag;
    state.captureRemaining = size;
    state.skipBytes = paddedSize - size;
    return;
  }
  registerRegularEntry(state, flag, size, block);
  state.skipBytes = paddedSize;
}

function hasInspectorFailed(state: InspectorState): boolean {
  return state.failure !== null;
}

function advanceInspector(state: InspectorState, chunk: Uint8Array): void {
  if (hasInspectorFailed(state) || chunk.length === 0) return;
  const buf = concatBytes(state.remainder, chunk);
  let pos = 0;
  while (!hasInspectorFailed(state) && pos < buf.length) {
    if (state.captureKind !== null && state.captureRemaining > 0) {
      const take = Math.min(state.captureRemaining, buf.length - pos);
      state.captureChunks.push(buf.subarray(pos, pos + take));
      pos += take;
      state.captureRemaining -= take;
      if (state.captureRemaining === 0) finalizeMetadataPayload(state);
      continue;
    }
    if (state.skipBytes > 0) {
      const skip = Math.min(state.skipBytes, buf.length - pos);
      pos += skip;
      state.skipBytes -= skip;
      continue;
    }
    if (buf.length - pos < TAR_BLOCK_SIZE) break;
    processHeaderBlock(state, buf.subarray(pos, pos + TAR_BLOCK_SIZE));
    pos += TAR_BLOCK_SIZE;
  }
  state.remainder = buf.subarray(pos);
}

function isInspectorIncomplete(state: InspectorState): boolean {
  return (
    state.remainder.length !== 0 ||
    state.skipBytes !== 0 ||
    state.captureKind !== null ||
    state.captureRemaining !== 0
  );
}

export function createTarEntryInspector(): TarEntryInspector {
  const state: InspectorState = {
    entries: [],
    seenPaths: new Set<string>(),
    symlinkPaths: new Set<string>(),
    pending: {},
    failure: null,
    remainder: new Uint8Array(0),
    skipBytes: 0,
    captureKind: null,
    captureRemaining: 0,
    captureChunks: [],
    sawEndOfArchive: false,
  };
  return {
    push(chunk: Uint8Array): void {
      advanceInspector(state, chunk);
    },
    finish(): TarInspectResult {
      if (state.failure !== null) return state.failure;
      if (isInspectorIncomplete(state)) {
        return { ok: false, code: "TAR_MALFORMED", message: "Truncated tar archive." };
      }
      return { ok: true, entries: state.entries };
    },
  };
}

export function inspectTarBuffer(tarBytes: Uint8Array): TarInspectResult {
  const inspector = createTarEntryInspector();
  inspector.push(tarBytes);
  return inspector.finish();
}
