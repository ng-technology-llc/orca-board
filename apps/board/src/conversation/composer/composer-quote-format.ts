export interface ComposerQuote {
  readonly text: string;
  readonly fromCode: boolean;
}

export interface QuoteDraftsController {
  readonly getQuotes: (agentId: string) => readonly ComposerQuote[];
  readonly addQuote: (agentId: string, quote: ComposerQuote) => void;
  readonly removeQuote: (agentId: string, index: number) => void;
  readonly markQuotesSent: (agentId: string, sentQuotes: readonly ComposerQuote[]) => void;
  readonly clearAll: () => void;
}

export function appendComposerQuote(
  quotes: readonly ComposerQuote[],
  quote: ComposerQuote,
): readonly ComposerQuote[] {
  return [...quotes, { text: quote.text, fromCode: quote.fromCode }];
}

export function removeComposerQuoteAt(
  quotes: readonly ComposerQuote[],
  index: number,
): readonly ComposerQuote[] {
  if (index < 0 || index >= quotes.length) return quotes;
  return [...quotes.slice(0, index), ...quotes.slice(index + 1)];
}

export function removeSentComposerQuotes(
  current: readonly ComposerQuote[],
  sent: readonly ComposerQuote[],
): readonly ComposerQuote[] {
  if (sent.length === 0 || current.length === 0) return current;
  const remaining = new Map<ComposerQuote, number>();
  for (const item of sent) {
    remaining.set(item, (remaining.get(item) ?? 0) + 1);
  }
  return current.filter((item) => {
    const count = remaining.get(item) ?? 0;
    if (count <= 0) return true;
    remaining.set(item, count - 1);
    return false;
  });
}

export function updateQuoteListForKey<TKey>(
  byKey: ReadonlyMap<TKey, readonly ComposerQuote[]>,
  key: TKey,
  updater: (prev: readonly ComposerQuote[]) => readonly ComposerQuote[],
): ReadonlyMap<TKey, readonly ComposerQuote[]> {
  const prev = byKey.get(key) ?? [];
  const nextList = updater(prev);
  if (nextList === prev) return byKey;
  const next = new Map(byKey);
  if (nextList.length === 0) next.delete(key);
  else next.set(key, nextList);
  return next;
}

function stripEdgeBlankLines(raw: string): readonly string[] {
  const lines = raw.replace(/\r\n/gu, "\n").split("\n");
  let start = 0;
  while (start < lines.length && (lines[start] ?? "").trim().length === 0) {
    start += 1;
  }
  let end = lines.length;
  while (end > start && (lines[end - 1] ?? "").trim().length === 0) {
    end -= 1;
  }
  return lines.slice(start, end);
}

function longestBacktickRun(lines: readonly string[]): number {
  let maxRun = 0;
  for (const line of lines) {
    for (const match of line.matchAll(/`+/gu)) {
      if (match[0].length > maxRun) {
        maxRun = match[0].length;
      }
    }
  }
  return maxRun;
}

function formatSingleQuote(quote: ComposerQuote): string | null {
  const lines = stripEdgeBlankLines(quote.text);
  if (lines.length === 0) return null;

  if (quote.fromCode) {
    const fence = "`".repeat(Math.max(3, longestBacktickRun(lines) + 1));
    const body = lines.map((line) => (line.length === 0 ? ">" : `> ${line}`));
    return [`> ${fence}`, ...body, `> ${fence}`].join("\n");
  }

  return lines.map((line) => (line.trim().length === 0 ? ">" : `> ${line}`)).join("\n");
}

export function formatQuotedMessage(
  quotes: readonly ComposerQuote[],
  text: string,
): string {
  if (quotes.length === 0) return text;

  const blocks = quotes
    .map(formatSingleQuote)
    .filter((block): block is string => block !== null);
  if (blocks.length === 0) return text;

  const quoteSection = blocks.join("\n\n");
  if (text.trim().length === 0) return quoteSection;
  return `${quoteSection}\n\n${text}`;
}
