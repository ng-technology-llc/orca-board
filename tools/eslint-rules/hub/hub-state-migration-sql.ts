export const HUB_STATE_TABLES: ReadonlySet<string> = new Set([
  "hub_work_groups",
  "hub_sub_tasks",
  "hub_liaisons",
]);

const IDENT_PATTERN = '(?:[a-z_][a-z0-9_]*|"(?:[^"]|"")+"|`(?:[^`]|``)+`|\\[[^\\]]+\\])';

const DDL_ALLOWLIST_PATTERNS: readonly RegExp[] = [
  new RegExp(`^CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${IDENT_PATTERN}\\s*\\(`, "iu"),
  new RegExp(
    `^ALTER\\s+TABLE\\s+${IDENT_PATTERN}\\s+(?:ADD\\s+(?:COLUMN\\s+)?|DROP\\s+(?:COLUMN\\s+)?|RENAME\\s+(?:TO\\s+|(?:COLUMN\\s+)?))`,
    "iu",
  ),
  new RegExp(
    `^CREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${IDENT_PATTERN}\\s+ON\\s+${IDENT_PATTERN}\\s*\\(`,
    "iu",
  ),
  new RegExp(`^DROP\\s+INDEX\\s+(?:IF\\s+EXISTS\\s+)?${IDENT_PATTERN}\\s*$`, "iu"),
  new RegExp(`^DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?${IDENT_PATTERN}\\s*$`, "iu"),
];

const INSERT_INTO_PREFIX_RE = new RegExp(`^INSERT\\s+INTO\\s+(${IDENT_PATTERN})\\s*`, "iu");

function skipLineComment(sql: string, start: number): number {
  const newline = sql.indexOf("\n", start + 2);
  return newline === -1 ? sql.length : newline + 1;
}

function skipBlockComment(sql: string, start: number): number {
  const close = sql.indexOf("*/", start + 2);
  return close === -1 ? -1 : close + 2;
}

function skipEscapedQuote(sql: string, start: number, quoteChar: string): number {
  let pos = start;
  while (pos < sql.length) {
    if (sql[pos] === quoteChar) {
      if (sql[pos + 1] === quoteChar) {
        pos += 2;
        continue;
      }
      return pos + 1;
    }
    pos += 1;
  }
  return -1;
}

function skipBracketIdent(sql: string, start: number): number {
  const close = sql.indexOf("]", start + 1);
  return close === -1 ? -1 : close + 1;
}

function advanceNonStatementToken(
  sql: string,
  index: number,
): { readonly nextIndex: number; readonly chunk: string } | null {
  const ch = sql[index];
  if (ch === "-" && sql[index + 1] === "-") {
    return { nextIndex: skipLineComment(sql, index), chunk: " " };
  }
  if (ch === "/" && sql[index + 1] === "*") {
    return { nextIndex: skipBlockComment(sql, index), chunk: " " };
  }
  if (ch === "'" || ch === '"' || ch === "`") {
    const next = skipEscapedQuote(sql, index + 1, ch);
    return { nextIndex: next, chunk: next === -1 ? "" : sql.slice(index, next) };
  }
  if (ch === "[") {
    const next = skipBracketIdent(sql, index);
    return { nextIndex: next, chunk: next === -1 ? "" : sql.slice(index, next) };
  }
  return null;
}

function splitSqlStatements(sql: string): readonly string[] | null {
  const statements: string[] = [];
  let buf = "";
  let i = 0;

  while (i < sql.length) {
    const token = advanceNonStatementToken(sql, i);
    if (token !== null) {
      if (token.nextIndex === -1) return null;
      buf += token.chunk;
      i = token.nextIndex;
      continue;
    }
    const ch = sql[i] ?? "";
    if (ch === ";") {
      const trimmed = buf.trim();
      if (trimmed.length > 0) statements.push(trimmed);
      buf = "";
      i += 1;
      continue;
    }
    buf += ch;
    i += 1;
  }

  const tail = buf.trim();
  if (tail.length > 0) statements.push(tail);
  return statements;
}

function findMatchingParenEnd(text: string): number {
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const token = advanceNonStatementToken(text, i);
    if (token !== null) {
      if (token.nextIndex === -1) return -1;
      i = token.nextIndex;
      continue;
    }
    const ch = text[i];
    if (ch === "(") depth += 1;
    if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return -1;
}

function stripQuotedTokens(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const token = advanceNonStatementToken(text, i);
    if (token !== null) {
      if (token.nextIndex === -1) return "";
      out += " ";
      i = token.nextIndex;
      continue;
    }
    out += text[i] ?? "";
    i += 1;
  }
  return out;
}

function unquoteSqlIdentifier(raw: string): string {
  if (raw.startsWith('"') && raw.endsWith('"')) {
    return raw.slice(1, -1).replaceAll('""', '"');
  }
  if (raw.startsWith("`") && raw.endsWith("`")) {
    return raw.slice(1, -1).replaceAll("``", "`");
  }
  if (raw.startsWith("[") && raw.endsWith("]")) {
    return raw.slice(1, -1);
  }
  return raw;
}

function isAllowedRebuildInsertSelect(stmt: string): boolean {
  const match = INSERT_INTO_PREFIX_RE.exec(stmt);
  const rawTarget = match?.[1];
  if (match === null || rawTarget === undefined) return false;
  const targetTable = unquoteSqlIdentifier(rawTarget).toLowerCase();
  if (HUB_STATE_TABLES.has(targetTable)) return false;

  let rest = stmt.slice(match[0].length);
  if (rest.startsWith("(")) {
    const parenEnd = findMatchingParenEnd(rest);
    if (parenEnd === -1) return false;
    rest = rest.slice(parenEnd).trimStart();
  }
  if (!/^SELECT\b/iu.test(rest)) return false;
  const unquotedRest = stripQuotedTokens(rest);
  return !/\bRETURNING\b/iu.test(unquotedRest);
}

function isAllowedHubStateMigrationStatement(stmt: string): boolean {
  if (DDL_ALLOWLIST_PATTERNS.some((pattern) => pattern.test(stmt))) {
    return true;
  }
  return isAllowedRebuildInsertSelect(stmt);
}

/**
 * Validates that a static migration SQL string in `sqlite-hub-state-migrations.ts`
 * contains only DDL statements or table-rebuild `INSERT INTO <new_table> SELECT ...`
 * row-copy statements, and never runtime state reads/writes.
 */
export function isAllowedHubStateMigrationSql(sql: string): boolean {
  const statements = splitSqlStatements(sql);
  if (statements === null || statements.length === 0) return false;
  return statements.every((stmt) => isAllowedHubStateMigrationStatement(stmt));
}
