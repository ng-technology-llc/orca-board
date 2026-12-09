function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function mergeConfigRecords(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, overrideValue] of Object.entries(override)) {
    const baseValue = result[key];
    result[key] =
      isPlainRecord(baseValue) && isPlainRecord(overrideValue)
        ? mergeConfigRecords(baseValue, overrideValue)
        : overrideValue;
  }
  return result;
}

function stripTomlComment(line: string): string {
  let quote: "'" | '"' | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
    } else if (ch === "\\" && quote === '"') {
      escaped = true;
    } else if (quote === null && (ch === '"' || ch === "'")) {
      quote = ch;
    } else if (quote !== null && ch === quote) {
      quote = null;
    } else if (quote === null && ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTableHeader(trimmed: string): {
  readonly isArrayTable: boolean;
  readonly path: readonly string[];
} | null {
  if (trimmed.startsWith("[[") && trimmed.endsWith("]]")) {
    const inner = trimmed.slice(2, -2).trim();
    return {
      isArrayTable: true,
      path: inner.split(".").map((part) => part.trim()),
    };
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    return {
      isArrayTable: false,
      path: inner.split(".").map((part) => part.trim()),
    };
  }
  return null;
}

function matchesSectionPath(
  sectionPath: readonly string[],
  targetPath: readonly string[],
): boolean {
  if (sectionPath.length !== targetPath.length) {
    return false;
  }
  return sectionPath.every((seg, idx) => seg === targetPath[idx]);
}

function readAssignmentKey(trimmed: string): string | null {
  const eqIdx = trimmed.indexOf("=");
  if (eqIdx <= 0) {
    return null;
  }
  return trimmed.slice(0, eqIdx).trim();
}

function isTargetPathMatch(
  sectionPath: readonly string[],
  arrayIndex: number | null,
  key: string,
  target: readonly string[],
): boolean {
  const fullPath =
    arrayIndex === null
      ? [...sectionPath, key]
      : [...sectionPath, String(arrayIndex), key];
  if (matchesSectionPath(fullPath, target)) {
    return true;
  }
  return (
    target.length > 0 &&
    fullPath.length > target.length &&
    matchesSectionPath(fullPath.slice(0, target.length), target)
  );
}

interface TomlScanState {
  currentSection: readonly string[];
  currentArrayIndex: number | null;
  sectionMatchLine: number | null;
  readonly arrayCounters: Map<string, number>;
}

function applyTableHeader(
  header: { readonly isArrayTable: boolean; readonly path: readonly string[] },
  lineNumber: number,
  target: readonly string[],
  state: TomlScanState,
): void {
  state.currentSection = header.path;
  if (header.isArrayTable) {
    const key = header.path.join(".");
    const nextIdx = (state.arrayCounters.get(key) ?? -1) + 1;
    state.arrayCounters.set(key, nextIdx);
    state.currentArrayIndex = nextIdx;
  } else {
    state.currentArrayIndex = null;
  }
  if (matchesSectionPath(state.currentSection, target)) {
    state.sectionMatchLine = lineNumber;
  }
}

/**
 * Locates the 1-based line number of a config field path inside a TOML source
 * string so Zod validation errors can point directly to the offending line.
 */
export function findTomlPathLine(
  tomlText: string,
  path: readonly PropertyKey[],
): number | null {
  const target = path.map((segment) => String(segment));
  if (target.length === 0) {
    return 1;
  }
  const lines = tomlText.split(/\r?\n/u);
  const state: TomlScanState = {
    currentSection: [],
    currentArrayIndex: null,
    sectionMatchLine: null,
    arrayCounters: new Map<string, number>(),
  };

  for (let i = 0; i < lines.length; i += 1) {
    const lineNumber = i + 1;
    const trimmed = stripTomlComment(lines[i] ?? "").trim();
    if (trimmed.length === 0) {
      continue;
    }
    const header = parseTableHeader(trimmed);
    if (header !== null) {
      applyTableHeader(header, lineNumber, target, state);
      continue;
    }
    const assignKey = readAssignmentKey(trimmed);
    if (
      assignKey !== null &&
      isTargetPathMatch(
        state.currentSection,
        state.currentArrayIndex,
        assignKey,
        target,
      )
    ) {
      return lineNumber;
    }
  }
  return state.sectionMatchLine;
}
