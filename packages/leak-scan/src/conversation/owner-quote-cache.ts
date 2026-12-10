import { performance } from "node:perf_hooks";
import {
  DEFAULT_OWNER_QUOTE_SHINGLE_K,
  inspectTextWithPostingLookup,
  type OwnerQuoteCheckResult,
} from "../leak-guard/owner-quote-matcher.ts";
import { QuoteCacheStore, type OpenQuoteCacheOptions } from "./quote-cache-store.ts";
import { syncStoreWithRoots } from "./quote-cache-sync.ts";
import { hashShingleToInt64 } from "./shingle-hash.ts";

export interface UpdateOwnerQuoteCacheOptions extends OpenQuoteCacheOptions {
  readonly roots: readonly string[];
  readonly cacheDir: string;
}

export interface OwnerQuoteCacheUpdateResult {
  readonly files: number;
  readonly bytesRead: number;
  readonly ms: number;
}

export interface OpenOwnerQuoteCacheSessionOptions extends UpdateOwnerQuoteCacheOptions {
  readonly proseThresholdUnits?: number;
  readonly unstrippedThresholdUnits?: number;
  readonly shingleK?: number;
  readonly maxGapTokens?: number;
}

export interface OwnerQuoteCacheSession {
  readonly files: number;
  readonly bytesRead: number;
  readonly checkText: (text: string) => OwnerQuoteCheckResult;
  readonly close: () => void;
}

export interface CheckOwnerQuoteCacheOptions extends OpenOwnerQuoteCacheSessionOptions {
  readonly text: string;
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

/**
 * Incrementally updates the local hash-only owner-quote cache from all
 * Claude Code and agy transcripts under `options.roots`.
 */
export function updateOwnerQuoteCache(
  options: UpdateOwnerQuoteCacheOptions,
): OwnerQuoteCacheUpdateResult {
  const t0 = performance.now();
  const store = QuoteCacheStore.open(
    options.cacheDir,
    options.busyTimeoutMs !== undefined ? { busyTimeoutMs: options.busyTimeoutMs } : undefined,
  );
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
 * Opens and incrementally syncs the owner-quote cache once, returning a
 * reusable query session so callers checking multiple commits or parts avoid
 * re-opening SQLite and re-scanning transcripts per item.
 */
export function openOwnerQuoteCacheSession(
  options: OpenOwnerQuoteCacheSessionOptions,
): OwnerQuoteCacheSession {
  const shingleK = options.shingleK ?? DEFAULT_OWNER_QUOTE_SHINGLE_K;
  const store = QuoteCacheStore.open(
    options.cacheDir,
    options.busyTimeoutMs !== undefined ? { busyTimeoutMs: options.busyTimeoutMs } : undefined,
  );
  try {
    const { files, bytesRead } = syncStoreWithRoots(store, options.roots, shingleK);
    store.refreshReadState();
    const checkText = (text: string): OwnerQuoteCheckResult =>
      inspectTextWithPostingLookup({
        text,
        shingleK,
        ...(options.proseThresholdUnits !== undefined
          ? { proseThresholdUnits: options.proseThresholdUnits }
          : {}),
        ...(options.unstrippedThresholdUnits !== undefined
          ? { unstrippedThresholdUnits: options.unstrippedThresholdUnits }
          : {}),
        ...(options.maxGapTokens !== undefined ? { maxGapTokens: options.maxGapTokens } : {}),
        lookupPostings: (key, pass) =>
          store.queryPostings(hashShingleToInt64(key, store.seed), pass),
      });
    return {
      files,
      bytesRead,
      checkText,
      close: () => {
        store.close();
      },
    };
  } catch (err: unknown) {
    store.close();
    throw err;
  }
}

/**
 * Incrementally updates the owner-quote cache and checks `options.text` for
 * substantial verbatim owner quotes via the shared two-pass matcher helper.
 */
export function checkTextAgainstOwnerQuoteCache(
  options: CheckOwnerQuoteCacheOptions,
): OwnerQuoteCacheCheckResult {
  const t0 = performance.now();
  const session = openOwnerQuoteCacheSession(options);
  try {
    const verdict = session.checkText(options.text);
    const scoreUnits =
      verdict.mode === "prose"
        ? verdict.proseScoreUnits
        : verdict.mode === "unstripped"
          ? verdict.unstrippedScoreUnits
          : Math.max(verdict.proseScoreUnits, verdict.unstrippedScoreUnits);
    return {
      matched: verdict.matched,
      mode: verdict.mode,
      scoreUnits,
      proseScoreUnits: verdict.proseScoreUnits,
      unstrippedScoreUnits: verdict.unstrippedScoreUnits,
      files: session.files,
      bytesRead: session.bytesRead,
      ms: roundMs(performance.now() - t0),
    };
  } finally {
    session.close();
  }
}
