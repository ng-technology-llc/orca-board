import type { ScanSourceLine, ScanVirtualFile } from "./types.ts";

const HUNK_RE = /^(@{2,})\s+((?:-\d+(?:,\d+)?\s+)+)\+(\d+)(?:,(\d+))?\s+\1/;

interface DiffParseState {
  readonly files: ScanVirtualFile[];
  readonly locationPrefix: string;
  currentFile: string | null;
  currentLines: ScanSourceLine[];
  pendingNewFile: string | null;
  currentLine: number;
  prefixLen: number;
  remainingParents: number[];
  remainingNew: number;
}

function flushCurrentFile(state: DiffParseState): void {
  if (state.currentFile !== null) {
    state.files.push({
      relPath: state.currentFile,
      locationPrefix: `${state.locationPrefix}文件 ${state.currentFile}`,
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
      location: `${state.locationPrefix}文件 ${state.currentFile} 第 ${String(state.currentLine)} 行`,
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
    const match = /^diff --git a\/.+ b\/(.+)$/.exec(rawLine);
    state.pendingNewFile = match?.[1] ?? null;
    return;
  }
  if (rawLine.startsWith("diff --cc ")) {
    flushCurrentFile(state);
    state.prefixLen = 0;
    state.pendingNewFile = rawLine.slice("diff --cc ".length).trim();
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

/**
 * 从 unified diff / combined merge diff 中按文件提取新增行与触及文件路径（跳过删除行）。
 */
export function parseDiffEntries(
  diffText: string,
  locationPrefix: string,
): readonly ScanVirtualFile[] {
  const state: DiffParseState = {
    files: [],
    locationPrefix,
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
): readonly ScanSourceLine[] {
  return parseDiffEntries(diffText, locationPrefix).flatMap((f) => f.lines);
}
