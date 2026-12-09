import type { ScanSourceLine, ScanVirtualFile } from "../shared/types.ts";

const HUNK_RE = /^(@{2,})\s+((?:-\d+(?:,\d+)?\s+)+)\+(\d+)(?:,(\d+))?\s+\1/;

export interface DiffLocationFormatter {
  readonly filePrefix: (locationPrefix: string, filePath: string) => string;
  readonly fileLine: (locationPrefix: string, filePath: string, lineNumber: number) => string;
}

const DEFAULT_DIFF_FORMATTER: DiffLocationFormatter = {
  filePrefix: (prefix, filePath) => `${prefix}file ${filePath}`,
  fileLine: (prefix, filePath, lineNumber) =>
    `${prefix}file ${filePath} line ${String(lineNumber)}`,
};

interface DiffParseState {
  readonly files: ScanVirtualFile[];
  readonly locationPrefix: string;
  readonly formatter: DiffLocationFormatter;
  currentFile: string | null;
  currentLines: ScanSourceLine[];
  pendingNewFile: string | null;
  currentLine: number;
  prefixLen: number;
  remainingParents: number[];
  remainingNew: number;
}

function extractDiffGitTargetPath(rawLine: string): string | null {
  const rest = rawLine.slice("diff --git ".length);
  if (!rest.startsWith("a/")) return null;
  const separatorIdx = rest.indexOf(" b/");
  if (separatorIdx === -1) return null;
  // When both sides are identical ("a/<p> b/<p>"), splitting at exact midpoint handles paths containing " b/".
  const halfLen = (rest.length - 1) / 2;
  if (
    Number.isInteger(halfLen) &&
    rest[halfLen] === " " &&
    rest.slice(halfLen + 1, halfLen + 3) === "b/" &&
    rest.slice(2, halfLen) === rest.slice(halfLen + 3)
  ) {
    return rest.slice(halfLen + 3);
  }
  const lastSepIdx = rest.lastIndexOf(" b/");
  return lastSepIdx === -1 ? null : rest.slice(lastSepIdx + 3);
}

function flushCurrentFile(state: DiffParseState): void {
  if (state.currentFile !== null) {
    const safePrefix = state.locationPrefix.trim().replace(/[,，]\s*$/u, "");
    state.files.push({
      relPath: state.currentFile,
      locationPrefix: state.formatter.filePrefix(state.locationPrefix, state.currentFile),
      ...(safePrefix.length > 0 ? { safeLocationPrefix: safePrefix } : {}),
      lines: state.currentLines,
    });
  }
  state.currentFile = null;
  state.currentLines = [];
}

function stepHunkLine(rawLine: string, state: DiffParseState): void {
  if (rawLine === "\\ No newline at end of file" || rawLine.length < state.prefixLen) {
    return;
  }
  const prefix = rawLine.slice(0, state.prefixLen);
  const content = rawLine.slice(state.prefixLen);
  for (let j = 0; j < state.remainingParents.length; j += 1) {
    const ch = prefix[j];
    const cur = state.remainingParents[j];
    if ((ch === "-" || ch === " ") && cur !== undefined && cur > 0) {
      state.remainingParents[j] = cur - 1;
    }
  }
  if (prefix.includes("-")) return;
  if (state.remainingNew > 0) state.remainingNew -= 1;
  if (prefix.includes("+") && state.currentFile !== null) {
    state.currentLines.push({
      location: state.formatter.fileLine(state.locationPrefix, state.currentFile, state.currentLine),
      text: content,
    });
  }
  state.currentLine += 1;
}

function parseHunkHeader(rawLine: string, state: DiffParseState): void {
  const hunk = HUNK_RE.exec(rawLine);
  if (hunk?.[1] !== undefined && hunk[2] !== undefined && hunk[3] !== undefined) {
    state.prefixLen = hunk[1].length - 1;
    state.remainingParents = [...hunk[2].matchAll(/-(\d+)(?:,(\d+))?/g)].map((m) =>
      m[2] !== undefined ? Number(m[2]) : 1,
    );
    state.currentLine = Number(hunk[3]);
    state.remainingNew = hunk[4] !== undefined ? Number(hunk[4]) : 1;
  }
}

function stepHeaderOrHunk(rawLine: string, state: DiffParseState): void {
  if (rawLine.startsWith("diff --git ")) {
    flushCurrentFile(state);
    state.prefixLen = 0;
    state.pendingNewFile = extractDiffGitTargetPath(rawLine);
    return;
  }
  if (rawLine.startsWith("diff --cc ")) {
    flushCurrentFile(state);
    state.prefixLen = 0;
    state.pendingNewFile = rawLine.slice("diff --cc ".length).trim();
    return;
  }
  if (rawLine.startsWith("rename to ") || rawLine.startsWith("copy to ")) {
    const target = rawLine.slice(rawLine.indexOf(" to ") + 4).trim();
    if (target.length > 0) {
      state.pendingNewFile = target;
      state.currentFile = target;
    }
    return;
  }
  if (rawLine.startsWith("new file mode ") && state.pendingNewFile !== null) {
    state.currentFile = state.pendingNewFile;
    return;
  }
  if (rawLine.startsWith("deleted file mode ")) {
    state.currentFile = null;
    state.pendingNewFile = null;
    return;
  }
  if (rawLine.startsWith("+++ ")) {
    const target = rawLine.slice(4).trim();
    state.currentFile =
      target === "/dev/null" ? null : target.startsWith("b/") ? target.slice(2) : target;
    state.prefixLen = 0;
    return;
  }
  if (rawLine.startsWith("--- ")) return;
  parseHunkHeader(rawLine, state);
}

export function parseDiffEntries(
  diffText: string,
  locationPrefix: string,
  formatter: DiffLocationFormatter = DEFAULT_DIFF_FORMATTER,
): readonly ScanVirtualFile[] {
  const state: DiffParseState = {
    files: [],
    locationPrefix,
    formatter,
    currentFile: null,
    currentLines: [],
    pendingNewFile: null,
    currentLine: 0,
    prefixLen: 0,
    remainingParents: [],
    remainingNew: 0,
  };

  for (const rawLine of diffText.split("\n")) {
    const inHunk =
      state.prefixLen > 0 &&
      (state.remainingNew > 0 || state.remainingParents.some((n) => n > 0));
    if (inHunk) {
      stepHunkLine(rawLine, state);
    } else {
      stepHeaderOrHunk(rawLine, state);
    }
  }

  flushCurrentFile(state);
  return state.files;
}

export function parseDiffAddedLines(
  diffText: string,
  locationPrefix: string,
  formatter: DiffLocationFormatter = DEFAULT_DIFF_FORMATTER,
): readonly ScanSourceLine[] {
  return parseDiffEntries(diffText, locationPrefix, formatter).flatMap((f) => f.lines);
}
