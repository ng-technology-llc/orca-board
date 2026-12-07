import {
  DEFAULT_OWNER_QUOTE_MAX_GAP_TOKENS,
  DEFAULT_OWNER_QUOTE_PROSE_THRESHOLD_UNITS,
  DEFAULT_OWNER_QUOTE_SHINGLE_K,
  DEFAULT_OWNER_QUOTE_UNSTRIPPED_THRESHOLD_UNITS,
} from "@orca-board/contract";

export interface QuoteToken {
  readonly norm: string;
  readonly weight: 1 | 2;
}

export interface OwnerQuoteMatcherOptions {
  readonly proseThresholdUnits?: number;
  readonly unstrippedThresholdUnits?: number;
  readonly shingleK?: number;
  readonly maxGapTokens?: number;
  readonly maxCorpusMessages?: number;
}

interface OwnerQuoteCheckResult {
  readonly matched: boolean;
  readonly mode: "prose" | "unstripped" | null;
  readonly proseScoreUnits: number;
  readonly unstrippedScoreUnits: number;
}

interface ShinglePosting {
  readonly docIdx: number;
  readonly pos: number;
}

interface ShingleHit {
  readonly queryPos: number;
  readonly docPos: number;
}

const FENCED_CODE_RE = /(?:^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\1[ \t]*(?=\n|$)|$)/gu;
const INLINE_CODE_RE = /`[^`\n]+`/gu;
const QUOTE_PREFIX_RE = /^[ \t]*>+[ \t]?/gmu;
const MIXED_TOKEN_RE = /(\p{Script=Han})|([A-Za-z0-9]+)/gu;
const DEFAULT_MAX_CORPUS_MESSAGES = 2000;

/**
 * Removes fenced code blocks, inline code spans, and Markdown blockquote
 * markers before prose-level owner quote matching (ADR 0018 & #95 benchmark).
 */
export function stripCodeForProse(text: string): string {
  return text
    .replace(FENCED_CODE_RE, "\n")
    .replace(INLINE_CODE_RE, " ")
    .replace(QUOTE_PREFIX_RE, "");
}

/**
 * Tokenizes mixed CJK and English text into weighted units:
 * 1 Han character = 1 unit, 1 ASCII word/number token = 2 units.
 */
export function tokenizeMixedUnits(text: string): readonly QuoteToken[] {
  const tokens: QuoteToken[] = [];
  for (const match of text.matchAll(MIXED_TOKEN_RE)) {
    const han = match[1];
    if (han !== undefined) {
      tokens.push({ norm: han, weight: 1 });
      continue;
    }
    const word = match[2];
    if (word !== undefined) {
      tokens.push({ norm: word.toLowerCase(), weight: 2 });
    }
  }
  return tokens;
}

function buildShingleKey(tokens: readonly QuoteToken[], start: number, k: number): string {
  let key = tokens[start]?.norm ?? "";
  for (let i = 1; i < k; i += 1) {
    key += `\u001f${tokens[start + i]?.norm ?? ""}`;
  }
  return key;
}

function sumRangeUnits(tokens: readonly QuoteToken[], start: number, endExclusive: number): number {
  let total = 0;
  const limit = Math.min(endExclusive, tokens.length);
  for (let i = Math.max(0, start); i < limit; i += 1) {
    total += tokens[i]?.weight ?? 0;
  }
  return total;
}

function scoreSortedHitsForDoc(
  queryTokens: readonly QuoteToken[],
  hits: readonly ShingleHit[],
  shingleK: number,
  maxGapTokens: number,
): number {
  let bestUnits = 0;
  let chainStartQ = -1;
  let chainEndQ = -1;
  let prevQ = -1;
  let prevD = -1;

  for (const hit of hits) {
    const canExtend =
      chainStartQ >= 0 &&
      hit.queryPos >= prevQ &&
      hit.queryPos <= prevQ + shingleK + maxGapTokens &&
      hit.docPos >= prevD &&
      hit.docPos <= prevD + shingleK + maxGapTokens;
    if (canExtend) {
      chainEndQ = Math.max(chainEndQ, hit.queryPos + shingleK);
      prevQ = hit.queryPos;
      prevD = hit.docPos;
    } else {
      if (chainStartQ >= 0) {
        bestUnits = Math.max(bestUnits, sumRangeUnits(queryTokens, chainStartQ, chainEndQ));
      }
      chainStartQ = hit.queryPos;
      chainEndQ = hit.queryPos + shingleK;
      prevQ = hit.queryPos;
      prevD = hit.docPos;
    }
  }
  if (chainStartQ >= 0) {
    bestUnits = Math.max(bestUnits, sumRangeUnits(queryTokens, chainStartQ, chainEndQ));
  }
  return bestUnits;
}

function scoreTokensAgainstIndex(
  queryTokens: readonly QuoteToken[],
  index: ReadonlyMap<string, readonly ShinglePosting[]>,
  shingleK: number,
  maxGapTokens: number,
): number {
  if (queryTokens.length < shingleK || index.size === 0) {
    return 0;
  }
  const hitsByDoc = new Map<number, ShingleHit[]>();
  const lastStart = queryTokens.length - shingleK;
  for (let qPos = 0; qPos <= lastStart; qPos += 1) {
    const postings = index.get(buildShingleKey(queryTokens, qPos, shingleK));
    if (postings === undefined) continue;
    for (const posting of postings) {
      let list = hitsByDoc.get(posting.docIdx);
      if (list === undefined) {
        list = [];
        hitsByDoc.set(posting.docIdx, list);
      }
      list.push({ queryPos: qPos, docPos: posting.pos });
    }
  }
  let maxScore = 0;
  for (const hits of hitsByDoc.values()) {
    hits.sort((a, b) => (a.queryPos !== b.queryPos ? a.queryPos - b.queryPos : a.docPos - b.docPos));
    const score = scoreSortedHitsForDoc(queryTokens, hits, shingleK, maxGapTokens);
    if (score > maxScore) maxScore = score;
  }
  return maxScore;
}

function indexMessageTokens(
  docIdx: number,
  tokens: readonly QuoteToken[],
  shingleK: number,
  index: Map<string, ShinglePosting[]>,
): void {
  if (tokens.length < shingleK) return;
  const lastStart = tokens.length - shingleK;
  for (let pos = 0; pos <= lastStart; pos += 1) {
    const key = buildShingleKey(tokens, pos, shingleK);
    let list = index.get(key);
    if (list === undefined) {
      list = [];
      index.set(key, list);
    }
    list.push({ docIdx, pos });
  }
}

export interface OwnerQuoteMatcher {
  readonly proseThresholdUnits: number;
  readonly unstrippedThresholdUnits: number;
  addOwnerMessage(text: string): void;
  replaceOwnerMessages(messages: readonly string[]): void;
  getMessageCount(): number;
  inspect(text: string): OwnerQuoteCheckResult;
}

class OwnerQuoteMatcherImpl implements OwnerQuoteMatcher {
  readonly proseThresholdUnits: number;
  readonly unstrippedThresholdUnits: number;
  private readonly shingleK: number;
  private readonly maxGapTokens: number;
  private readonly maxCorpusMessages: number;
  private messages: string[] = [];
  private proseIndex = new Map<string, ShinglePosting[]>();
  private rawIndex = new Map<string, ShinglePosting[]>();

  constructor(options?: OwnerQuoteMatcherOptions) {
    this.proseThresholdUnits =
      options?.proseThresholdUnits ?? DEFAULT_OWNER_QUOTE_PROSE_THRESHOLD_UNITS;
    this.unstrippedThresholdUnits =
      options?.unstrippedThresholdUnits ?? DEFAULT_OWNER_QUOTE_UNSTRIPPED_THRESHOLD_UNITS;
    this.shingleK = options?.shingleK ?? DEFAULT_OWNER_QUOTE_SHINGLE_K;
    this.maxGapTokens = options?.maxGapTokens ?? DEFAULT_OWNER_QUOTE_MAX_GAP_TOKENS;
    this.maxCorpusMessages = options?.maxCorpusMessages ?? DEFAULT_MAX_CORPUS_MESSAGES;
  }

  private rebuildAll(): void {
    this.proseIndex = new Map();
    this.rawIndex = new Map();
    for (let docIdx = 0; docIdx < this.messages.length; docIdx += 1) {
      const msg = this.messages[docIdx] ?? "";
      indexMessageTokens(docIdx, tokenizeMixedUnits(stripCodeForProse(msg)), this.shingleK, this.proseIndex);
      indexMessageTokens(docIdx, tokenizeMixedUnits(msg), this.shingleK, this.rawIndex);
    }
  }

  addOwnerMessage(text: string): void {
    const trimmed = text.trim();
    if (trimmed.length === 0) return;
    if (this.messages.length >= this.maxCorpusMessages) {
      this.messages = [...this.messages.slice(-(this.maxCorpusMessages - 1)), trimmed];
      this.rebuildAll();
      return;
    }
    const docIdx = this.messages.length;
    this.messages.push(trimmed);
    indexMessageTokens(docIdx, tokenizeMixedUnits(stripCodeForProse(trimmed)), this.shingleK, this.proseIndex);
    indexMessageTokens(docIdx, tokenizeMixedUnits(trimmed), this.shingleK, this.rawIndex);
  }

  replaceOwnerMessages(messages: readonly string[]): void {
    const nonEmpty = messages.map((m) => m.trim()).filter((m) => m.length > 0);
    this.messages = nonEmpty.slice(-this.maxCorpusMessages);
    this.rebuildAll();
  }

  getMessageCount(): number {
    return this.messages.length;
  }

  inspect(text: string): OwnerQuoteCheckResult {
    const proseTokens = tokenizeMixedUnits(stripCodeForProse(text));
    const proseScoreUnits = scoreTokensAgainstIndex(
      proseTokens,
      this.proseIndex,
      this.shingleK,
      this.maxGapTokens,
    );
    if (proseScoreUnits >= this.proseThresholdUnits) {
      return {
        matched: true,
        mode: "prose",
        proseScoreUnits,
        unstrippedScoreUnits: proseScoreUnits,
      };
    }
    const rawTokens = tokenizeMixedUnits(text);
    const unstrippedScoreUnits = scoreTokensAgainstIndex(
      rawTokens,
      this.rawIndex,
      this.shingleK,
      this.maxGapTokens,
    );
    if (unstrippedScoreUnits >= this.unstrippedThresholdUnits) {
      return {
        matched: true,
        mode: "unstripped",
        proseScoreUnits,
        unstrippedScoreUnits,
      };
    }
    return {
      matched: false,
      mode: null,
      proseScoreUnits,
      unstrippedScoreUnits,
    };
  }
}

export function createOwnerQuoteMatcher(
  options?: OwnerQuoteMatcherOptions,
): OwnerQuoteMatcher {
  return new OwnerQuoteMatcherImpl(options);
}
