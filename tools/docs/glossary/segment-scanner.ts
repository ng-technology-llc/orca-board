import { findBacktickCodeSpans } from "../../quality/check-shared.ts";
import {
  getGlossaryMatcher,
  isSameTerm,
  type AvoidTermEntry,
  type CompiledGlossaryMatcher,
  type CompiledTerm,
  type GlossaryViolation,
  type ParsedGlossary,
  type TextSpan,
} from "./types.ts";

interface FormalMatchSpan extends TextSpan {
  readonly term: string;
}

interface AvoidCandidateMatch extends TextSpan {
  readonly matchedText: string;
  readonly replacement: string;
}

interface RawAvoidHit extends TextSpan {
  readonly avoid: string;
  readonly replacement: string;
}

function isAsciiWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /^[A-Za-z0-9_]$/u.test(ch);
}

function isAsciiPathNeighbor(ch: string | undefined): boolean {
  return ch !== undefined && /^[A-Za-z0-9_.-]$/u.test(ch);
}

function findNextDoubleTilde(
  line: string,
  fromIndex: number,
  codeSpans: readonly TextSpan[],
): number {
  let pos = fromIndex;
  while (pos < line.length) {
    const innerCode = codeSpans.find((c) => pos >= c.start && pos < c.end);
    if (innerCode !== undefined) {
      pos = innerCode.end;
      continue;
    }
    if (line[pos] !== "~") {
      pos += 1;
      continue;
    }
    let runEnd = pos;
    while (runEnd < line.length && line[runEnd] === "~") {
      runEnd += 1;
    }
    if (runEnd - pos === 2) return pos;
    pos = runEnd;
  }
  return -1;
}

function findStrikethroughMentionSpans(
  line: string,
  avoidTerms: readonly AvoidTermEntry[],
): readonly TextSpan[] {
  const codeSpans = findBacktickCodeSpans(line);
  const mentions: TextSpan[] = [];
  let i = 0;

  while (i < line.length) {
    const enclosingCode = codeSpans.find((c) => i >= c.start && i < c.end);
    if (enclosingCode !== undefined) {
      i = enclosingCode.end;
      continue;
    }
    if (line[i] !== "~") {
      i += 1;
      continue;
    }
    let openEnd = i;
    while (openEnd < line.length && line[openEnd] === "~") {
      openEnd += 1;
    }
    if (openEnd - i !== 2) {
      i = openEnd;
      continue;
    }
    const closeStart = findNextDoubleTilde(line, openEnd, codeSpans);
    if (closeStart === -1) {
      i = openEnd;
      continue;
    }
    const inner = line.slice(openEnd, closeStart);
    const fullEnd = closeStart + 2;
    if (inner.length > 0 && avoidTerms.some((entry) => isSameTerm(inner, entry.avoid))) {
      mentions.push({ start: i, end: fullEnd });
    }
    i = fullEnd;
  }
  return mentions;
}

function findUrlSpans(text: string): readonly TextSpan[] {
  const spans: TextSpan[] = [];
  for (const match of text.matchAll(/https?:\/\/[^\s)>\]"'`]+/gu)) {
    const start = match.index;
    spans.push({ start, end: start + match[0].length });
  }
  return spans;
}

function isStandaloneAsciiBoundary(ch: string | undefined, nextCh: string | undefined): boolean {
  if (isAsciiWordChar(ch)) return false;
  if (ch === "." && isAsciiWordChar(nextCh)) return false;
  if (ch === "-" && (nextCh === "-" || isAsciiWordChar(nextCh))) return false;
  if (ch === "/" && isAsciiPathNeighbor(nextCh)) return false;
  return true;
}

function isStandaloneAsciiOccurrence(text: string, start: number, end: number): boolean {
  const prev = start > 0 ? text[start - 1] : undefined;
  const prev2 = start > 1 ? text[start - 2] : undefined;
  const next = end < text.length ? text[end] : undefined;
  const next2 = end + 1 < text.length ? text[end + 1] : undefined;
  return isStandaloneAsciiBoundary(prev, prev2) && isStandaloneAsciiBoundary(next, next2);
}

function findCompiledTermOccurrences(text: string, compiled: CompiledTerm): readonly TextSpan[] {
  const spans: TextSpan[] = [];
  const { literal, asciiPattern } = compiled;
  if (literal.length === 0) return spans;

  if (asciiPattern !== null) {
    asciiPattern.lastIndex = 0;
    let match = asciiPattern.exec(text);
    while (match !== null) {
      const start = match.index;
      const end = start + match[0].length;
      if (isStandaloneAsciiOccurrence(text, start, end)) {
        spans.push({ start, end });
      }
      match = asciiPattern.exec(text);
    }
    return spans;
  }

  let searchFrom = 0;
  while (searchFrom <= text.length - literal.length) {
    const found = text.indexOf(literal, searchFrom);
    if (found === -1) break;
    spans.push({ start: found, end: found + literal.length });
    searchFrom = found + 1;
  }
  return spans;
}

function collectRawAvoidHits(
  text: string,
  matcher: CompiledGlossaryMatcher,
  skipPureAsciiAvoid: boolean,
): readonly RawAvoidHit[] {
  const hits: RawAvoidHit[] = [];
  for (const entry of matcher.avoidTerms) {
    if (skipPureAsciiAvoid && entry.isPureAscii) continue;
    for (const span of findCompiledTermOccurrences(text, entry)) {
      hits.push({
        start: span.start,
        end: span.end,
        avoid: entry.literal,
        replacement: entry.replacement,
      });
    }
  }
  return hits;
}

function collectFormalMatches(
  text: string,
  matcher: CompiledGlossaryMatcher,
): readonly FormalMatchSpan[] {
  const formalMatches: FormalMatchSpan[] = [];
  for (const formal of matcher.formalTerms) {
    for (const span of findCompiledTermOccurrences(text, formal)) {
      formalMatches.push({ term: formal.literal, start: span.start, end: span.end });
    }
  }
  return formalMatches;
}

function isSpanShielded(
  span: TextSpan,
  avoidTerm: string,
  urlSpans: readonly TextSpan[],
  mentionSpans: readonly TextSpan[],
  formalMatches: readonly FormalMatchSpan[],
): boolean {
  if (urlSpans.some((u) => span.start < u.end && span.end > u.start)) return true;
  if (mentionSpans.some((m) => span.start >= m.start && span.end <= m.end)) return true;
  return formalMatches.some(
    (f) =>
      f.start < span.end &&
      f.end > span.start &&
      !(f.start >= span.start && f.end <= span.end && !isSameTerm(f.term, avoidTerm)),
  );
}

function deduplicateOverlappingCandidates(
  candidates: readonly AvoidCandidateMatch[],
): readonly AvoidCandidateMatch[] {
  const byLengthDesc = [...candidates].sort((a, b) => {
    const lenDiff = b.end - b.start - (a.end - a.start);
    return lenDiff !== 0 ? lenDiff : a.start - b.start;
  });
  const accepted: AvoidCandidateMatch[] = [];
  for (const cand of byLengthDesc) {
    if (!accepted.some((kept) => cand.start < kept.end && cand.end > kept.start)) {
      accepted.push(cand);
    }
  }
  accepted.sort((a, b) => a.start - b.start);
  return accepted;
}

export function scanSingleLineSegment(params: {
  readonly file: string;
  readonly lineNumber: number;
  readonly columnOffset: number;
  readonly text: string;
  readonly glossary: ParsedGlossary;
  readonly allowStrikethroughMention: boolean;
  readonly skipPureAsciiAvoid: boolean;
}): readonly GlossaryViolation[] {
  const { file, lineNumber, columnOffset, text, glossary } = params;
  if (text.trim().length === 0) return [];

  const matcher = getGlossaryMatcher(glossary);
  if (!matcher.mayContainAvoid(text, params.skipPureAsciiAvoid)) return [];

  const rawHits = collectRawAvoidHits(text, matcher, params.skipPureAsciiAvoid);
  if (rawHits.length === 0) return [];

  const urlSpans = findUrlSpans(text);
  const mentionSpans = params.allowStrikethroughMention
    ? findStrikethroughMentionSpans(text, glossary.avoidTerms)
    : [];
  const formalMatches = collectFormalMatches(text, matcher);

  const candidates: AvoidCandidateMatch[] = [];
  for (const hit of rawHits) {
    if (isSpanShielded(hit, hit.avoid, urlSpans, mentionSpans, formalMatches)) continue;
    candidates.push({
      start: hit.start,
      end: hit.end,
      matchedText: text.slice(hit.start, hit.end),
      replacement: hit.replacement,
    });
  }
  if (candidates.length === 0) return [];

  return deduplicateOverlappingCandidates(candidates).map((hit) => ({
    file,
    line: lineNumber,
    column: columnOffset + hit.start + 1,
    message: `出现词汇表「别说」的词「${hit.matchedText}」，请改用「${hit.replacement}」`,
  }));
}
