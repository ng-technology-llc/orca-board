export interface QuoteToken {
  readonly norm: string;
  readonly weight: 1 | 2;
}

const FENCED_CODE_RE = /(?:^|\n)[ \t]*(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)(?:\n[ \t]*\1[ \t]*(?=\n|$)|$)/gu;
const INLINE_CODE_RE = /`([^`\n]+)`/gu;
const QUOTE_PREFIX_RE = /^[ \t]*>+[ \t]?/gmu;
const MIXED_TOKEN_RE = /(\p{Script=Han})|([A-Za-z0-9]+)/gu;
const HAN_CHAR_RE = /\p{Script=Han}/gu;
const PROSE_FENCE_LANGS: ReadonlySet<string> = new Set(["", "txt", "text", "plain", "md", "markdown"]);
const CODE_SYNTAX_CHAR_RE = /[{};=<>$\\]/u;

function countHanChars(text: string): number {
  return text.match(HAN_CHAR_RE)?.length ?? 0;
}

function shouldKeepFencedBlockAsProse(langRaw: string, body: string): boolean {
  const hanCount = countHanChars(body);
  const tokens = tokenizeMixedUnits(body);
  if (hanCount >= 10 && tokens.length > 0 && hanCount / tokens.length >= 0.35) {
    return true;
  }
  const lang = langRaw.trim().toLowerCase().split(/\s+/u)[0] ?? "";
  if (PROSE_FENCE_LANGS.has(lang) && !CODE_SYNTAX_CHAR_RE.test(body) && tokens.length >= 6) {
    return true;
  }
  return false;
}

/**
 * Strips genuine fenced code blocks and inline code spans while preserving
 * natural-language prose smuggled inside backticks or text fences (ADR 0018).
 */
export function stripCodeForProse(text: string): string {
  const withoutFences = text.replace(FENCED_CODE_RE, (...args: readonly unknown[]) => {
    const langRaw = typeof args[2] === "string" ? args[2] : "";
    const body = typeof args[3] === "string" ? args[3] : "";
    return shouldKeepFencedBlockAsProse(langRaw, body) ? `\n${body}\n` : "\n";
  });
  const withoutInline = withoutFences.replace(INLINE_CODE_RE, (...args: readonly unknown[]) => {
    const inner = typeof args[1] === "string" ? args[1] : "";
    return countHanChars(inner) >= 6 ? ` ${inner} ` : " ";
  });
  return withoutInline.replace(QUOTE_PREFIX_RE, "");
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

export function buildShingleKey(tokens: readonly QuoteToken[], start: number, k: number): string {
  let key = tokens[start]?.norm ?? "";
  for (let i = 1; i < k; i += 1) {
    key += `\u001f${tokens[start + i]?.norm ?? ""}`;
  }
  return key;
}

export function sumRangeUnits(tokens: readonly QuoteToken[], start: number, endExclusive: number): number {
  let total = 0;
  const limit = Math.min(endExclusive, tokens.length);
  for (let i = Math.max(0, start); i < limit; i += 1) {
    total += tokens[i]?.weight ?? 0;
  }
  return total;
}
