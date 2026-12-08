export const MAX_GIT_ALIAS_DEPTH = 8;

export type SplitAliasResult =
  | { readonly ok: true; readonly tokens: readonly string[] }
  | { readonly ok: false; readonly reason: "empty" | "unclosed_quote" | "trailing_backslash" };

export type GitAliasLookupResult =
  | { readonly kind: "found"; readonly value: string }
  | { readonly kind: "not_found" }
  | { readonly kind: "error"; readonly message: string };

export type GitAliasLookupFn = (params: {
  readonly aliasName: string;
  readonly lookupArgs: readonly string[];
}) => GitAliasLookupResult | Promise<GitAliasLookupResult>;

export function isShellAlias(rawValue: string): boolean {
  return rawValue.trimStart().startsWith("!");
}

interface AliasTokenizerState {
  readonly tokens: string[];
  current: string;
  hasToken: boolean;
  quote: "'" | '"' | null;
}

function consumeEscapedChar(
  raw: string,
  index: number,
  state: AliasTokenizerState,
): number | "trailing_backslash" {
  const next = raw[index + 1];
  if (next === undefined) return "trailing_backslash";
  state.current += next;
  state.hasToken = true;
  return index + 2;
}

function stepQuotedChar(
  raw: string,
  index: number,
  ch: string,
  state: AliasTokenizerState,
): number | "trailing_backslash" {
  if (state.quote === "'") {
    if (ch === "'") state.quote = null;
    else state.current += ch;
    return index + 1;
  }
  if (ch === '"') {
    state.quote = null;
    return index + 1;
  }
  if (ch === "\\") return consumeEscapedChar(raw, index, state);
  state.current += ch;
  return index + 1;
}

function stepUnquotedChar(
  raw: string,
  index: number,
  ch: string,
  state: AliasTokenizerState,
): number | "trailing_backslash" {
  if (ch === "'" || ch === '"') {
    state.quote = ch;
    state.hasToken = true;
    return index + 1;
  }
  if (ch === "\\") return consumeEscapedChar(raw, index, state);
  if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
    if (state.hasToken) {
      state.tokens.push(state.current);
      state.current = "";
      state.hasToken = false;
    }
    return index + 1;
  }
  state.current += ch;
  state.hasToken = true;
  return index + 1;
}

/**
 * Splits a non-shell Git alias string into argv tokens following Git's
 * `split_cmdline` quoting and backslash-escaping semantics.
 */
export function splitGitAliasCommandLine(raw: string): SplitAliasResult {
  const state: AliasTokenizerState = { tokens: [], current: "", hasToken: false, quote: null };
  for (let i = 0; i < raw.length; ) {
    const ch = raw[i];
    if (ch === undefined) break;
    const next =
      state.quote !== null
        ? stepQuotedChar(raw, i, ch, state)
        : stepUnquotedChar(raw, i, ch, state);
    if (next === "trailing_backslash") return { ok: false, reason: "trailing_backslash" };
    i = next;
  }
  if (state.quote !== null) return { ok: false, reason: "unclosed_quote" };
  if (state.hasToken) state.tokens.push(state.current);
  if (state.tokens.length === 0) return { ok: false, reason: "empty" };
  return { ok: true, tokens: state.tokens };
}

function collectSafeChdirArgsForLookup(globalArgs: readonly string[]): readonly string[] {
  const out: string[] = [];
  for (let i = 0; i < globalArgs.length; ) {
    const arg = globalArgs[i];
    if (arg === undefined) break;
    if (arg === "-C") {
      const val = globalArgs[i + 1];
      if (val !== undefined) out.push("-C", val);
      i += 2;
      continue;
    }
    if (arg.startsWith("-C") && arg.length > 2) {
      out.push("-C", arg.slice(2));
    }
    i += 1;
  }
  return out;
}

/**
 * Builds a hardened read-only `git config --get` argv to resolve an alias from
 * repo/global/system configuration (preserving `-C` and disabling hooks/fsmonitor).
 */
export function buildGitAliasLookupArgs(
  globalArgs: readonly string[],
  aliasName: string,
): readonly string[] {
  return [
    ...collectSafeChdirArgsForLookup(globalArgs),
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.pager=cat",
    "config",
    "--get",
    "--",
    `alias.${aliasName.toLowerCase()}`,
  ];
}
