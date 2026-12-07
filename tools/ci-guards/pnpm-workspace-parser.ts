const FORBIDDEN_YAML_LINE_RE =
  /^(?:---|\.\.\.)(?:\s|$)|:\s*[|>][+-]?\d*(?:\s+#.*)?$/u;

interface ParsedWorkspaceYaml {
  readonly catalog: ReadonlyMap<string, string>;
  readonly nonCatalog: ReadonlyMap<string, readonly string[]>;
  readonly catalogBlockStart: number;
  readonly catalogBlockEnd: number;
  readonly catalogIndent: string;
}

export type ParseWorkspaceOutcome =
  | { readonly ok: true; readonly data: ParsedWorkspaceYaml }
  | { readonly ok: false; readonly reason: string };

interface QuoteScanState {
  quote: "'" | '"' | null;
  escaped: boolean;
}

function advanceQuoteState(state: QuoteScanState, ch: string): boolean {
  if (state.escaped) {
    state.escaped = false;
    return true;
  }
  if (state.quote === '"' && ch === "\\") {
    state.escaped = true;
    return true;
  }
  if (state.quote !== null) {
    if (ch === state.quote) state.quote = null;
    return true;
  }
  if (ch === "'" || ch === '"') {
    state.quote = ch;
    return true;
  }
  return false;
}

function findUnquotedIndex(
  line: string,
  predicate: (ch: string, idx: number) => boolean,
): number {
  const state: QuoteScanState = { quote: null, escaped: false };
  for (let idx = 0; idx < line.length; idx += 1) {
    const ch = line[idx] ?? "";
    if (!advanceQuoteState(state, ch) && predicate(ch, idx)) {
      return idx;
    }
  }
  return -1;
}

function stripYamlComment(rawLine: string): string {
  const commentIdx = findUnquotedIndex(
    rawLine,
    (ch, idx) => ch === "#" && (idx === 0 || /\s/u.test(rawLine[idx - 1] ?? "")),
  );
  return (commentIdx === -1 ? rawLine : rawLine.slice(0, commentIdx)).trimEnd();
}

function unquoteYamlScalar(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\(["\\])/gu, "$1");
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/gu, "'");
  }
  if (/^[&*!{[]/u.test(trimmed)) return null;
  return trimmed;
}

function splitKeyValue(
  cleanedLine: string,
): { readonly key: string; readonly rawValue: string } | null {
  const colonIdx = findUnquotedIndex(
    cleanedLine,
    (ch, idx) =>
      ch === ":" &&
      (idx + 1 === cleanedLine.length || /\s/u.test(cleanedLine[idx + 1] ?? "")),
  );
  if (colonIdx === -1) return null;
  const key = unquoteYamlScalar(cleanedLine.slice(0, colonIdx));
  if (key === null || key.length === 0) return null;
  return { key, rawValue: cleanedLine.slice(colonIdx + 1).trim() };
}

function hasForbiddenUnquotedToken(cleanedLine: string): boolean {
  if (FORBIDDEN_YAML_LINE_RE.test(cleanedLine.trim())) return true;
  const stripped = cleanedLine
    .replace(/"(?:\\.|[^"\\])*"/gu, '""')
    .replace(/'(?:''|[^'])*'/gu, "''");
  return (
    /(?:^|\s)[&*][A-Za-z0-9_-]+/u.test(stripped) ||
    /(?:^|\s)<<\s*:/u.test(stripped)
  );
}

interface ParseState {
  readonly catalog: Map<string, string>;
  readonly nonCatalog: Map<string, string[]>;
  activeSection: string | null;
  catalogBlockStart: number;
  catalogBlockEnd: number;
  catalogIndent: string;
}

function handleTopLevelLine(
  cleaned: string,
  idx: number,
  state: ParseState,
): string | null {
  const pair = splitKeyValue(cleaned);
  if (pair === null) return `第 ${String(idx + 1)} 行顶层键格式非法`;
  if (pair.key === "catalog") {
    if (state.catalogBlockStart !== -1) {
      return `第 ${String(idx + 1)} 行出现重复的顶层 catalog 区块`;
    }
    if (pair.rawValue.length > 0) {
      return `第 ${String(idx + 1)} 行 catalog 不支持行内写法，请按多行映射书写`;
    }
    state.activeSection = "catalog";
    state.catalogBlockStart = idx;
    state.catalogBlockEnd = idx + 1;
    return null;
  }
  if (state.nonCatalog.has(pair.key)) {
    return `第 ${String(idx + 1)} 行出现重复的顶层字段 "${pair.key}"`;
  }
  state.activeSection = pair.key;
  state.nonCatalog.set(pair.key, pair.rawValue.length > 0 ? [pair.rawValue] : []);
  return null;
}

function handleIndentedLine(
  cleaned: string,
  idx: number,
  state: ParseState,
): string | null {
  if (state.activeSection === null) return `第 ${String(idx + 1)} 行存在无归属的缩进行`;
  const indentMatch = /^( +)/u.exec(cleaned);
  if (indentMatch === null || cleaned.includes("\t")) {
    return `第 ${String(idx + 1)} 行缩进非法（只允许空格缩进）`;
  }
  const indent = indentMatch[1] ?? "  ";
  const trimmed = cleaned.trim();
  if (state.activeSection !== "catalog") {
    state.nonCatalog.get(state.activeSection)?.push(`${indent}${trimmed}`);
    return null;
  }
  if (state.catalogIndent.length === 0) {
    state.catalogIndent = indent;
  } else if (indent !== state.catalogIndent) {
    return `第 ${String(idx + 1)} 行 catalog 条目缩进不一致（禁止嵌套结构）`;
  }
  state.catalogBlockEnd = idx + 1;
  const pair = splitKeyValue(trimmed);
  if (pair === null) return `第 ${String(idx + 1)} 行 catalog 条目格式非法`;
  const version = unquoteYamlScalar(pair.rawValue);
  if (version === null) {
    return `第 ${String(idx + 1)} 行 catalog 条目 "${pair.key}" 缺少合法版本号`;
  }
  if (state.catalog.has(pair.key)) {
    return `第 ${String(idx + 1)} 行 catalog 存在重复键 "${pair.key}"`;
  }
  state.catalog.set(pair.key, version);
  return null;
}

export function parseWorkspaceYaml(content: string): ParseWorkspaceOutcome {
  const lines = content.split(/\r?\n/u);
  const state: ParseState = {
    catalog: new Map(),
    nonCatalog: new Map(),
    activeSection: null,
    catalogBlockStart: -1,
    catalogBlockEnd: -1,
    catalogIndent: "",
  };
  for (let idx = 0; idx < lines.length; idx += 1) {
    const cleaned = stripYamlComment(lines[idx] ?? "");
    if (cleaned.trim().length === 0) continue;
    if (hasForbiddenUnquotedToken(cleaned)) {
      return {
        ok: false,
        reason: `第 ${String(idx + 1)} 行包含不受支持的 YAML 高级语法（锚点/别名/合并键/多文档/块标量）`,
      };
    }
    const err =
      cleaned.startsWith(" ") || cleaned.startsWith("\t")
        ? handleIndentedLine(cleaned, idx, state)
        : handleTopLevelLine(cleaned, idx, state);
    if (err !== null) return { ok: false, reason: err };
  }
  return {
    ok: true,
    data: {
      catalog: state.catalog,
      nonCatalog: state.nonCatalog,
      catalogBlockStart: state.catalogBlockStart,
      catalogBlockEnd: state.catalogBlockEnd,
      catalogIndent: state.catalogIndent.length > 0 ? state.catalogIndent : "  ",
    },
  };
}
