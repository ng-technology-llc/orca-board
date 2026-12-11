import {
  buildShingleKey,
  sumRangeUnits,
  type QuoteToken,
} from "../shared/owner-quote-tokens.ts";

export interface PublicMainPosting {
  readonly blobId: number;
  readonly pos: number;
}

export type PublicMainPostingLookup = (
  shingleKey: string,
  pass?: "prose" | "raw",
) => readonly PublicMainPosting[] | undefined;

interface PublicMainRun {
  readonly startQ: number;
  lastQ: number;
}

function flushPublicMainRun(
  tokens: readonly QuoteToken[],
  run: PublicMainRun,
  shingleK: number,
  thresholdUnits: number,
  masked: Uint8Array,
): void {
  const endExclusive = run.lastQ + shingleK;
  if (sumRangeUnits(tokens, run.startQ, endExclusive) < thresholdUnits) return;
  for (let i = run.startQ; i < endExclusive; i += 1) {
    masked[i] = 1;
  }
}

function recordPublicMainHit(params: {
  readonly tokens: readonly QuoteToken[];
  readonly diagRuns: Map<number, PublicMainRun>;
  readonly diagonal: number;
  readonly qPos: number;
  readonly shingleK: number;
  readonly thresholdUnits: number;
  readonly masked: Uint8Array;
}): void {
  const { tokens, diagRuns, diagonal, qPos, shingleK, thresholdUnits, masked } = params;
  const existing = diagRuns.get(diagonal);
  if (existing === undefined) {
    diagRuns.set(diagonal, { startQ: qPos, lastQ: qPos });
    return;
  }
  if (qPos === existing.lastQ + 1) {
    existing.lastQ = qPos;
    return;
  }
  if (qPos === existing.lastQ) return;
  flushPublicMainRun(tokens, existing, shingleK, thresholdUnits, masked);
  diagRuns.set(diagonal, { startQ: qPos, lastQ: qPos });
}

/**
 * Marks token indices covered by any verbatim contiguous match (>= thresholdUnits)
 * inside a single tracked file on the target public main branch.
 */
export function computePublicMainMask(
  tokens: readonly QuoteToken[],
  lookupPublicMainPostings: PublicMainPostingLookup,
  shingleK: number,
  thresholdUnits: number,
  pass: "prose" | "raw" = "raw",
): Uint8Array {
  const masked = new Uint8Array(tokens.length);
  if (tokens.length < shingleK) return masked;
  const runsByBlob = new Map<number, Map<number, PublicMainRun>>();
  const lastStart = tokens.length - shingleK;
  for (let qPos = 0; qPos <= lastStart; qPos += 1) {
    const postings = lookupPublicMainPostings(buildShingleKey(tokens, qPos, shingleK), pass);
    if (postings === undefined || postings.length === 0) continue;
    for (const posting of postings) {
      let diagRuns = runsByBlob.get(posting.blobId);
      if (diagRuns === undefined) {
        diagRuns = new Map<number, PublicMainRun>();
        runsByBlob.set(posting.blobId, diagRuns);
      }
      recordPublicMainHit({
        tokens,
        diagRuns,
        diagonal: qPos - posting.pos,
        qPos,
        shingleK,
        thresholdUnits,
        masked,
      });
    }
  }
  for (const diagRuns of runsByBlob.values()) {
    for (const run of diagRuns.values()) {
      flushPublicMainRun(tokens, run, shingleK, thresholdUnits, masked);
    }
  }
  return masked;
}

/**
 * Splits `tokens` around masked indices into contiguous unmasked slices of at
 * least `minLen` tokens so masked public-main regions cannot form shingles or
 * bridge gaps between surrounding non-public tokens.
 */
export function splitUnmaskedTokenRuns(
  tokens: readonly QuoteToken[],
  masked: Uint8Array,
  minLen: number,
): readonly (readonly QuoteToken[])[] {
  const runs: (readonly QuoteToken[])[] = [];
  let start = -1;
  for (let i = 0; i <= tokens.length; i += 1) {
    const isUnmasked = i < tokens.length && masked[i] === 0;
    if (isUnmasked) {
      if (start === -1) start = i;
      continue;
    }
    if (start !== -1) {
      if (i - start >= minLen) runs.push(tokens.slice(start, i));
      start = -1;
    }
  }
  return runs;
}
