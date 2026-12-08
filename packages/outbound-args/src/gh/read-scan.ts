import {
  extractShortClusterTail,
  matchBooleanLongFlag,
  matchValueFlag,
  scanArgsWithDoubleDash,
} from "./flags.ts";
import {
  GENERATED_GH_READ_RULES,
  type CompactGhReadRuleTuple,
} from "./generated-read-rules.ts";
import { extractGhRepoFromResourceUrl, parseGhRepoRef } from "./repo.ts";

export interface DecodedGhReadRule {
  readonly boolLong: ReadonlySet<string>;
  readonly valLong: ReadonlySet<string>;
  readonly boolShort: ReadonlySet<string>;
  readonly valShort: ReadonlySet<string>;
  readonly repoPosMode: 0 | 1;
}

const DECODED_CACHE = new Map<string, DecodedGhReadRule>();

function toAsciiCharSet(raw: string): ReadonlySet<string> {
  const out = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== undefined) out.add(ch);
  }
  return out;
}

function decodeTuple(tuple: CompactGhReadRuleTuple): DecodedGhReadRule {
  return {
    boolLong: tuple[0].length === 0 ? new Set() : new Set(tuple[0].split(" ")),
    valLong: tuple[1].length === 0 ? new Set() : new Set(tuple[1].split(" ")),
    boolShort: toAsciiCharSet(tuple[2]),
    valShort: toAsciiCharSet(tuple[3]),
    repoPosMode: tuple[4],
  };
}

export function getGhReadSubcommandRule(key: string): DecodedGhReadRule | null {
  const cached = DECODED_CACHE.get(key);
  if (cached !== undefined) return cached;
  const tuple = GENERATED_GH_READ_RULES[key];
  if (tuple === undefined) return null;
  const decoded = decodeTuple(tuple);
  DECODED_CACHE.set(key, decoded);
  return decoded;
}

export type GhReadRestScanResult =
  | {
      readonly ok: true;
      readonly rawRepos: readonly string[];
      readonly hostnames: readonly string[];
    }
  | {
      readonly ok: false;
      readonly code: "unrecognized_flag" | "repo_mismatch";
      readonly detail: string;
    };

interface ReadScanState {
  readonly rawRepos: string[];
  readonly hostnames: string[];
  readonly positionals: string[];
  unrecognizedFlag: string | undefined;
}

function stepReadLongFlag(
  args: readonly string[],
  index: number,
  arg: string,
  rule: DecodedGhReadRule,
  state: ReadScanState,
): number {
  const eqIdx = arg.indexOf("=");
  const name = eqIdx > 2 ? arg.slice(0, eqIdx) : arg;
  if (rule.valLong.has(name)) {
    const matched = matchValueFlag(args, index, [name], []);
    if (matched !== null) {
      if (name === "--repo") state.rawRepos.push(matched.value);
      if (name === "--hostname" || name === "--host") state.hostnames.push(matched.value);
      return matched.nextIndex;
    }
  }
  if (matchBooleanLongFlag(arg, rule.boolLong)) return index + 1;
  state.unrecognizedFlag ??= arg;
  return index + 1;
}

function stepReadShortCluster(
  args: readonly string[],
  index: number,
  arg: string,
  rule: DecodedGhReadRule,
  state: ReadScanState,
): number {
  for (let pos = 1; pos < arg.length; pos += 1) {
    const ch = arg[pos];
    if (ch === undefined) break;
    if (rule.valShort.has(ch)) {
      const tail = extractShortClusterTail(args, index, arg, pos);
      if (ch === "R") state.rawRepos.push(tail.value);
      if (ch === "h" && (rule.valLong.has("--hostname") || rule.valLong.has("--host"))) {
        state.hostnames.push(tail.value);
      }
      return tail.nextIdx;
    }
    if (rule.boolShort.has(ch)) continue;
    state.unrecognizedFlag ??= `-${ch}`;
    return index + 1;
  }
  return index + 1;
}

function checkRepoSlugPositionals(
  key: string,
  positionals: readonly string[],
  rawRepos: string[],
): { readonly ok: true } | { readonly ok: false; readonly code: "repo_mismatch"; readonly detail: string } {
  if (key === "repo:view") {
    rawRepos.push(...positionals);
    return positionals.length > 1
      ? { ok: false, code: "repo_mismatch", detail: positionals.join(" ") }
      : { ok: true };
  }
  if (positionals[0] !== undefined) rawRepos.push(positionals[0]);
  return positionals.length > 2
    ? { ok: false, code: "repo_mismatch", detail: positionals.join(" ") }
    : { ok: true };
}

function collectPositionalRepos(
  key: string,
  rule: DecodedGhReadRule,
  positionals: readonly string[],
  rawRepos: string[],
): { readonly ok: true } | { readonly ok: false; readonly code: "repo_mismatch"; readonly detail: string } {
  for (const pos of positionals) {
    if (extractGhRepoFromResourceUrl(pos) !== null) rawRepos.push(pos);
  }
  if (rule.repoPosMode === 1) {
    return checkRepoSlugPositionals(key, positionals, rawRepos);
  }
  for (const pos of positionals) {
    if (parseGhRepoRef(pos) !== null) rawRepos.push(pos);
  }
  return { ok: true };
}

/**
 * Strictly scans arguments of a safe read-only `gh` subcommand against the
 * mechanically generated flag table (`GENERATED_GH_READ_RULES`), failing closed
 * on any unrecognized flag and extracting all repo/URL/hostname targets.
 */
export function scanGhReadSubcommandRest(
  key: string,
  rest: readonly string[],
): GhReadRestScanResult {
  const rule = getGhReadSubcommandRule(key);
  if (rule === null) {
    return { ok: false, code: "unrecognized_flag", detail: key };
  }
  const state: ReadScanState = {
    rawRepos: [],
    hostnames: [],
    positionals: [],
    unrecognizedFlag: undefined,
  };
  scanArgsWithDoubleDash(
    rest,
    (arg) => { state.positionals.push(arg); },
    (i, arg) => {
      if (arg.startsWith("--")) return stepReadLongFlag(rest, i, arg, rule, state);
      if (arg.startsWith("-") && arg.length >= 2) return stepReadShortCluster(rest, i, arg, rule, state);
      state.positionals.push(arg);
      return i + 1;
    },
  );
  if (state.unrecognizedFlag !== undefined) {
    return { ok: false, code: "unrecognized_flag", detail: state.unrecognizedFlag };
  }
  const posCheck = collectPositionalRepos(key, rule, state.positionals, state.rawRepos);
  if (!posCheck.ok) return posCheck;
  return { ok: true, rawRepos: state.rawRepos, hostnames: state.hostnames };
}
