import {
  buildValidatedTarEntry,
  canonicalTarLookupKey,
  checkTarAncestorPaths,
  validateTarSymlinkTarget,
} from "./tar-path-rules.ts";
import {
  MAX_TAR_METADATA_BYTES,
  TAR_BLOCK_SIZE,
  isZeroTarBlock,
  parseAndValidateUstarHeader,
  parseStrictPaxRecords,
  type InspectedTarEntry,
  type ParsedUstarHeader,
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

export type TarParseEvent =
  | { readonly type: "entry_start"; readonly entry: InspectedTarEntry }
  | { readonly type: "entry_data"; readonly entry: InspectedTarEntry; readonly chunk: Uint8Array }
  | { readonly type: "entry_end"; readonly entry: InspectedTarEntry };

export type TarParseStepResult =
  | { readonly ok: true; readonly events: readonly TarParseEvent[] }
  | TarInspectFailure;

export interface TarStreamParser {
  push(chunk: Uint8Array): TarParseStepResult;
  finish(): TarInspectResult;
}

export interface TarEntryInspector {
  push(chunk: Uint8Array): void;
  finish(): TarInspectResult;
}

interface ParserState {
  readonly entries: InspectedTarEntry[];
  readonly seenPathsLower: Set<string>;
  readonly nonDirPathsLower: Set<string>;
  readonly symlinkPathsLower: Set<string>;
  pending: PendingTarOverrides | null;
  activeEntry: InspectedTarEntry | null;
  activeDataRemaining: number;
  paxRemaining: number;
  paxChunks: Uint8Array[];
  skipBytes: number;
  zeroBlockCount: number;
  failure: TarInspectFailure | null;
  remainder: Uint8Array;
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

function getParserFailure(state: ParserState): TarInspectFailure | null {
  return state.failure;
}

function registerCanonicalEntry(
  state: ParserState,
  header: ParsedUstarHeader,
  events: TarParseEvent[],
): void {
  const overrides = state.pending;
  state.pending = null;
  const built = buildValidatedTarEntry({
    header,
    overrides,
    seenPathsLower: state.seenPathsLower,
    nonDirPathsLower: state.nonDirPathsLower,
    symlinkPathsLower: state.symlinkPathsLower,
  });
  if (!built.ok) {
    state.failure = built;
    return;
  }
  const { entry } = built;
  const key = canonicalTarLookupKey(entry.normalizedPath);
  state.seenPathsLower.add(key);
  if (entry.kind !== "directory") state.nonDirPathsLower.add(key);
  if (entry.kind === "symlink") state.symlinkPathsLower.add(key);
  state.entries.push(entry);
  events.push({ type: "entry_start", entry });
  if (entry.kind === "file" && entry.size > 0) {
    const padded = Math.ceil(entry.size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
    state.activeEntry = entry;
    state.activeDataRemaining = entry.size;
    state.skipBytes = padded - entry.size;
  } else {
    events.push({ type: "entry_end", entry });
  }
}

function beginPaxCapture(state: ParserState, size: number): void {
  if (state.pending !== null) {
    state.failure = { ok: false, code: "TAR_MALFORMED", message: "Consecutive PAX metadata headers are forbidden." };
    return;
  }
  if (size <= 0 || size > MAX_TAR_METADATA_BYTES) {
    state.failure = { ok: false, code: "TAR_MALFORMED", message: "Invalid PAX metadata header size." };
    return;
  }
  const padded = Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
  state.paxRemaining = size;
  state.paxChunks = [];
  state.skipBytes = padded - size;
}

function processHeaderBlock(state: ParserState, block: Uint8Array, events: TarParseEvent[]): void {
  if (isZeroTarBlock(block)) {
    if (state.pending !== null) {
      state.failure = { ok: false, code: "TAR_MALFORMED", message: "Dangling PAX header before end-of-archive." };
      return;
    }
    state.zeroBlockCount += 1;
    return;
  }
  if (state.zeroBlockCount > 0) {
    state.failure = { ok: false, code: "TAR_MALFORMED", message: "Unexpected non-zero tar entry after end-of-archive zero block." };
    return;
  }
  const parsed = parseAndValidateUstarHeader(block);
  if (!parsed.ok) {
    state.failure = parsed;
    return;
  }
  if (parsed.header.typeflag === "x") {
    beginPaxCapture(state, parsed.header.size);
    return;
  }
  registerCanonicalEntry(state, parsed.header, events);
}

function consumeZeroPadding(state: ParserState, slice: Uint8Array): void {
  for (const byte of slice) {
    if (byte !== 0) {
      state.failure = { ok: false, code: "TAR_MALFORMED", message: "Non-zero tar block padding detected." };
      return;
    }
  }
  state.skipBytes -= slice.length;
}

function consumePaxSlice(state: ParserState, slice: Uint8Array): void {
  state.paxChunks.push(slice);
  state.paxRemaining -= slice.length;
  if (state.paxRemaining !== 0) return;
  const parsed = parseStrictPaxRecords(mergeChunks(state.paxChunks));
  state.paxChunks = [];
  if (!parsed.ok) state.failure = parsed;
  else state.pending = parsed.overrides;
}

function consumeSingleStep(
  state: ParserState,
  buf: Uint8Array,
  pos: number,
  events: TarParseEvent[],
): number | null {
  if (state.paxRemaining > 0) {
    const take = Math.min(state.paxRemaining, buf.length - pos);
    consumePaxSlice(state, buf.subarray(pos, pos + take));
    return pos + take;
  }
  if (state.activeEntry !== null && state.activeDataRemaining > 0) {
    const take = Math.min(state.activeDataRemaining, buf.length - pos);
    events.push({ type: "entry_data", entry: state.activeEntry, chunk: buf.subarray(pos, pos + take) });
    state.activeDataRemaining -= take;
    if (state.activeDataRemaining === 0) {
      events.push({ type: "entry_end", entry: state.activeEntry });
      state.activeEntry = null;
    }
    return pos + take;
  }
  if (state.skipBytes > 0) {
    const skip = Math.min(state.skipBytes, buf.length - pos);
    consumeZeroPadding(state, buf.subarray(pos, pos + skip));
    return pos + skip;
  }
  if (buf.length - pos < TAR_BLOCK_SIZE) return null;
  processHeaderBlock(state, buf.subarray(pos, pos + TAR_BLOCK_SIZE), events);
  return pos + TAR_BLOCK_SIZE;
}

function advanceParser(state: ParserState, chunk: Uint8Array): TarParseStepResult {
  if (state.failure !== null) return state.failure;
  if (chunk.length === 0) return { ok: true, events: [] };
  const events: TarParseEvent[] = [];
  const buf = concatBytes(state.remainder, chunk);
  let pos = 0;
  while (getParserFailure(state) === null && pos < buf.length) {
    const nextPos = consumeSingleStep(state, buf, pos, events);
    if (nextPos === null) break;
    pos = nextPos;
  }
  state.remainder = buf.subarray(pos);
  return getParserFailure(state) ?? { ok: true, events };
}

function finishParser(state: ParserState): TarInspectResult {
  if (state.failure !== null) return state.failure;
  if (
    state.remainder.length !== 0 ||
    state.skipBytes !== 0 ||
    state.paxRemaining !== 0 ||
    state.activeEntry !== null ||
    state.pending !== null ||
    state.zeroBlockCount < 2
  ) {
    return { ok: false, code: "TAR_MALFORMED", message: "Truncated or incomplete tar archive." };
  }
  for (const entry of state.entries) {
    const ancErr = checkTarAncestorPaths(entry.normalizedPath, state.nonDirPathsLower, state.symlinkPathsLower);
    if (ancErr !== null) return ancErr;
    if (entry.kind === "symlink") {
      const symErr = validateTarSymlinkTarget(entry.normalizedPath, entry.linkTarget ?? "", state.symlinkPathsLower);
      if (symErr !== null) return symErr;
    }
  }
  return { ok: true, entries: state.entries };
}

export function createTarStreamParser(): TarStreamParser {
  const state: ParserState = {
    entries: [],
    seenPathsLower: new Set<string>(),
    nonDirPathsLower: new Set<string>(),
    symlinkPathsLower: new Set<string>(),
    pending: null,
    activeEntry: null,
    activeDataRemaining: 0,
    paxRemaining: 0,
    paxChunks: [],
    skipBytes: 0,
    zeroBlockCount: 0,
    failure: null,
    remainder: new Uint8Array(0),
  };
  return {
    push: (chunk: Uint8Array): TarParseStepResult => advanceParser(state, chunk),
    finish: (): TarInspectResult => finishParser(state),
  };
}

export function createTarEntryInspector(): TarEntryInspector {
  const parser = createTarStreamParser();
  return {
    push(chunk: Uint8Array): void {
      parser.push(chunk);
    },
    finish: (): TarInspectResult => parser.finish(),
  };
}

export function inspectTarBuffer(tarBytes: Uint8Array): TarInspectResult {
  const inspector = createTarEntryInspector();
  inspector.push(tarBytes);
  return inspector.finish();
}
