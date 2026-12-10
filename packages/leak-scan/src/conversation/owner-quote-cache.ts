import { performance } from "node:perf_hooks";
import {
  DEFAULT_OWNER_QUOTE_MAX_GAP_TOKENS,
  DEFAULT_OWNER_QUOTE_PROSE_THRESHOLD_UNITS,
  DEFAULT_OWNER_QUOTE_SHINGLE_K,
  DEFAULT_OWNER_QUOTE_UNSTRIPPED_THRESHOLD_UNITS,
  buildShingleKey,
  scoreHitsByDoc,
  stripCodeForProse,
  tokenizeMixedUnits,
  type QuoteToken,
  type ShingleHit,
} from "../leak-guard/owner-quote-matcher.ts";
import { QuoteCacheStore } from "./quote-cache-store.ts";
import { syncStoreWithRoots } from "./quote-cache-sync.ts";
import { hashShingleToInt64 } from "./shingle-hash.ts";

export interface UpdateOwnerQuoteCacheOptions {
  readonly roots: readonly string[];
  readonly cacheDir: string;
}

export interface OwnerQuoteCacheUpdateResult {
  readonly files: number;
  readonly bytesRead: number;
  readonly ms: number;
}

export interface CheckOwnerQuoteCacheOptions extends UpdateOwnerQuoteCacheOptions {
  readonly text: string;
  readonly proseThresholdUnits?: number;
  readonly unstrippedThresholdUnits?: number;
  readonly shingleK?: number;
  readonly maxGapTokens?: number;
}

export interface OwnerQuoteCacheCheckResult {
  readonly matched: boolean;
  readonly mode: "prose" | "unstripped" | null;
  readonly scoreUnits: number;
  readonly proseScoreUnits: number;
  readonly unstrippedScoreUnits: number;
  readonly files: number;
  readonly bytesRead: number;
  readonly ms: number;
}

function roundMs(durationMs: number): number {
  return Math.round(durationMs * 1000) / 1000;
}

function scoreTokensAgainstStore(
  store: QuoteCacheStore,
  queryTokens: readonly QuoteToken[],
  mode: "prose" | "raw",
  shingleK: number,
  maxGapTokens: number,
): number {
  if (queryTokens.length < shingleK) return 0;
  const hitsByDoc = new Map<number, ShingleHit[]>();
  const lastStart = queryTokens.length - shingleK;
  for (let qPos = 0; qPos <= lastStart; qPos += 1) {
    const key = buildShingleKey(queryTokens, qPos, shingleK);
    const hash = hashShingleToInt64(key, store.seed);
    const postings = store.queryPostings(hash, mode);
    for (const posting of postings) {
      let list = hitsByDoc.get(posting.docId);
      if (list === undefined) {
        list = [];
        hitsByDoc.set(posting.docId, list);
      }
      list.push({ queryPos: qPos, docPos: posting.pos });
    }
  }
  return scoreHitsByDoc(queryTokens, hitsByDoc, shingleK, maxGapTokens);
}

/**
 * Incrementally updates the local hash-only owner-quote cache from all
 * Claude Code and agy transcripts under `options.roots`.
 */
export function updateOwnerQuoteCache(
  options: UpdateOwnerQuoteCacheOptions,
): OwnerQuoteCacheUpdateResult {
  const t0 = performance.now();
  const store = QuoteCacheStore.open(options.cacheDir);
  try {
    const { files, bytesRead } = syncStoreWithRoots(
      store,
      options.roots,
      DEFAULT_OWNER_QUOTE_SHINGLE_K,
    );
    return { files, bytesRead, ms: roundMs(performance.now() - t0) };
  } finally {
    store.close();
  }
}

/**
 * Incrementally updates the owner-quote cache and checks `options.text` for
 * substantial verbatim owner quotes using the exact same two-pass scoring
 * rules as `createOwnerQuoteMatcher`.
 */
export function checkTextAgainstOwnerQuoteCache(
  options: CheckOwnerQuoteCacheOptions,
): OwnerQuoteCacheCheckResult {
  const t0 = performance.now();
  const proseThreshold = options.proseThresholdUnits ?? DEFAULT_OWNER_QUOTE_PROSE_THRESHOLD_UNITS;
  const unstrippedThreshold =
    options.unstrippedThresholdUnits ?? DEFAULT_OWNER_QUOTE_UNSTRIPPED_THRESHOLD_UNITS;
  const shingleK = options.shingleK ?? DEFAULT_OWNER_QUOTE_SHINGLE_K;
  const maxGapTokens = options.maxGapTokens ?? DEFAULT_OWNER_QUOTE_MAX_GAP_TOKENS;

  const store = QuoteCacheStore.open(options.cacheDir);
  try {
    const { files, bytesRead } = syncStoreWithRoots(store, options.roots, shingleK);
    const proseTokens = tokenizeMixedUnits(stripCodeForProse(options.text));
    const proseScoreUnits = scoreTokensAgainstStore(
      store, proseTokens, "prose", shingleK, maxGapTokens,
    );
    if (proseScoreUnits >= proseThreshold) {
      return {
        matched: true,
        mode: "prose",
        scoreUnits: proseScoreUnits,
        proseScoreUnits,
        unstrippedScoreUnits: proseScoreUnits,
        files,
        bytesRead,
        ms: roundMs(performance.now() - t0),
      };
    }
    const rawTokens = tokenizeMixedUnits(options.text);
    const unstrippedScoreUnits = scoreTokensAgainstStore(
      store, rawTokens, "raw", shingleK, maxGapTokens,
    );
    if (unstrippedScoreUnits >= unstrippedThreshold) {
      return {
        matched: true,
        mode: "unstripped",
        scoreUnits: unstrippedScoreUnits,
        proseScoreUnits,
        unstrippedScoreUnits,
        files,
        bytesRead,
        ms: roundMs(performance.now() - t0),
      };
    }
    return {
      matched: false,
      mode: null,
      scoreUnits: Math.max(proseScoreUnits, unstrippedScoreUnits),
      proseScoreUnits,
      unstrippedScoreUnits,
      files,
      bytesRead,
      ms: roundMs(performance.now() - t0),
    };
  } finally {
    store.close();
  }
}
