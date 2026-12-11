export interface ComposerQuote {
  readonly text: string;
  readonly fromCode: boolean;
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
