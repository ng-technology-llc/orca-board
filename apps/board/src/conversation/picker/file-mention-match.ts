import type { AgentFileEntry } from "@orca-board/contract";
import { buildPickerOptionIds } from "./composer-picker-shared.ts";

const WHITESPACE_RE = /\s/u;

export interface FileMentionTrigger {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

export interface AppliedFileMention {
  readonly nextText: string;
  readonly nextCursor: number;
}

export interface DisplayFilePathParts {
  readonly directoryPrefix: string;
  readonly fileName: string;
}

/**
 * Extracts an active `@<query>` trigger immediately preceding the caret.
 * Trigger activates only when selection is collapsed and the token before the caret
 * starts with `@` at index 0 or right after whitespace (excluding `a@b.com`).
 */
export function extractFileMentionTrigger(
  text: string,
  selectionStart: number,
  selectionEnd: number = selectionStart,
): FileMentionTrigger | null {
  if (selectionStart !== selectionEnd) return null;
  const cursor = Math.max(0, Math.min(selectionStart, text.length));
  let tokenStart = cursor;
  while (tokenStart > 0 && !WHITESPACE_RE.test(text.charAt(tokenStart - 1))) {
    tokenStart -= 1;
  }
  if (tokenStart >= cursor || text.charAt(tokenStart) !== "@") {
    return null;
  }
  return {
    start: tokenStart,
    end: cursor,
    query: text.slice(tokenStart + 1, cursor),
  };
}

function joinAbsoluteFilePath(root: string, relativePath: string): string {
  const normalizedRoot = root === "/" ? "" : root.replace(/\/+$/u, "");
  const normalizedRelative = relativePath.replace(/^\/+/u, "");
  return `${normalizedRoot}/${normalizedRelative}`;
}

/**
 * Formats a repository file as an absolute path followed by a single trailing space.
 * Wraps the path in double quotes if it contains any whitespace.
 */
export function formatSelectedFilePath(root: string, relativePath: string): string {
  const absolute = joinAbsoluteFilePath(root, relativePath);
  return `${WHITESPACE_RE.test(absolute) ? `"${absolute}"` : absolute} `;
}

/**
 * Replaces the active `@query` range with the formatted absolute file path and returns
 * the updated text plus the caret index right after the inserted text.
 */
export function applyFileMentionSelection(
  text: string,
  trigger: FileMentionTrigger,
  root: string,
  relativePath: string,
): AppliedFileMention {
  const inserted = formatSelectedFilePath(root, relativePath);
  const before = text.slice(0, trigger.start);
  const after = text.slice(trigger.end);
  return {
    nextText: `${before}${inserted}${after}`,
    nextCursor: before.length + inserted.length,
  };
}

/**
 * Splits a repository-relative POSIX path into a dimmed directory prefix and emphasized filename.
 */
export function splitDisplayFilePath(relativePath: string): DisplayFilePathParts {
  const lastSlash = relativePath.lastIndexOf("/");
  if (lastSlash < 0) {
    return { directoryPrefix: "", fileName: relativePath };
  }
  return {
    directoryPrefix: relativePath.slice(0, lastSlash + 1),
    fileName: relativePath.slice(lastSlash + 1),
  };
}

/**
 * Generates stable, unique HTML option IDs keyed by relative file path.
 */
export function buildFileOptionIds(
  listboxId: string,
  files: readonly AgentFileEntry[],
): readonly string[] {
  return buildPickerOptionIds(
    listboxId,
    "file",
    files.map((entry) => entry.path),
  );
}
