import type { SlashCommand } from "@orca-board/contract";

const WHITESPACE_RE = /\s/u;
const NAME_TOKEN_SPLIT_RE = /[:_-]+/u;
const DESCRIPTION_WORD_RE = /[\p{L}\p{N}]+/gu;
const NON_ID_CHAR_RE = /[^A-Za-z0-9_-]/gu;

export interface IndexedSlashCommand {
  readonly command: SlashCommand;
  readonly index: number;
  readonly nameLower: string;
  readonly nameTokens: readonly string[];
  readonly aliasLowers: readonly string[];
  readonly aliasTokens: readonly string[];
  readonly descriptionWords: readonly string[];
}

function splitNameTokens(lower: string): readonly string[] {
  return lower.split(NAME_TOKEN_SPLIT_RE).filter((token) => token.length > 0);
}

function extractDescriptionWords(description: string): readonly string[] {
  const lower = description.toLowerCase();
  const words = new Set<string>();
  for (const part of lower.split(WHITESPACE_RE)) {
    if (part.length > 0) words.add(part);
  }
  for (const match of lower.matchAll(DESCRIPTION_WORD_RE)) {
    const token = match[0];
    if (token.length > 0) words.add(token);
  }
  return Array.from(words);
}

/**
 * Extracts the active slash-command filter query when the composer value starts
 * with `/` and still consists of a single token (before any whitespace).
 */
export function extractSlashQuery(text: string): string | null {
  if (!text.startsWith("/") || WHITESPACE_RE.test(text)) {
    return null;
  }
  return text.slice(1);
}

/**
 * Pre-computes lowercase tokens for fast filtering across hundreds of commands.
 */
export function indexSlashCommands(
  commands: readonly SlashCommand[],
): readonly IndexedSlashCommand[] {
  return commands.map((command, index) => {
    const nameLower = command.name.toLowerCase();
    const aliasLowers = command.aliases.map((alias) => alias.toLowerCase());
    return {
      command,
      index,
      nameLower,
      nameTokens: splitNameTokens(nameLower),
      aliasLowers,
      aliasTokens: aliasLowers.flatMap(splitNameTokens),
      descriptionWords: extractDescriptionWords(command.description),
    };
  });
}

function scoreIndexedCommand(
  entry: IndexedSlashCommand,
  queryLower: string,
): number | null {
  if (entry.nameLower === queryLower) return 0;
  if (entry.aliasLowers.some((alias) => alias === queryLower)) return 1;
  if (entry.nameLower.startsWith(queryLower)) return 2;
  if (entry.aliasLowers.some((alias) => alias.startsWith(queryLower))) return 3;
  if (
    entry.nameTokens.some((token) => token.startsWith(queryLower)) ||
    entry.aliasTokens.some((token) => token.startsWith(queryLower))
  ) {
    return 4;
  }
  if (entry.descriptionWords.some((word) => word.startsWith(queryLower))) {
    return 5;
  }
  return null;
}

/**
 * Filters and ranks slash commands using Claude Code terminal menu semantics:
 * exact name > exact alias > name prefix > alias prefix > token prefix (`:`, `-`, `_`) >
 * description word prefix, preserving original order within each rank.
 */
export function filterSlashCommands(
  indexed: readonly IndexedSlashCommand[],
  query: string,
): readonly SlashCommand[] {
  const queryLower = query.toLowerCase();
  if (queryLower.length === 0) {
    return indexed.map((entry) => entry.command);
  }
  const scored: { readonly command: SlashCommand; readonly rank: number; readonly index: number }[] = [];
  for (const entry of indexed) {
    const rank = scoreIndexedCommand(entry, queryLower);
    if (rank !== null) {
      scored.push({ command: entry.command, rank, index: entry.index });
    }
  }
  scored.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index));
  return scored.map((item) => item.command);
}

/**
 * Formats a picked command for insertion at the start of the composer.
 */
export function formatSelectedSlashCommand(name: string): string {
  return `/${name} `;
}

function encodeCommandIdPart(name: string): string {
  return name.replace(
    NON_ID_CHAR_RE,
    (ch) => `_x${(ch.codePointAt(0) ?? 0).toString(16)}_`,
  );
}

/**
 * Generates stable, unique, valid HTML option IDs keyed by command name.
 */
export function buildSlashOptionIds(
  listboxId: string,
  commands: readonly SlashCommand[],
): readonly string[] {
  const counts = new Map<string, number>();
  return commands.map((command) => {
    const encoded = encodeCommandIdPart(command.name);
    const seen = counts.get(encoded) ?? 0;
    counts.set(encoded, seen + 1);
    return seen === 0
      ? `${listboxId}-cmd-${encoded}`
      : `${listboxId}-cmd-${encoded}-${String(seen)}`;
  });
}
