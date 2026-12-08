import {
  extractShortClusterTail,
  matchValueFlag,
  scanArgsWithDoubleDash,
  type FlagSpec,
  type GhFileRefItem,
  type GhInlineTextItem,
  type SubcommandRule,
} from "./rules.ts";

const FILL_LONG_FLAGS = new Set([
  "--fill",
  "--fill=true",
  "--fill-first",
  "--fill-first=true",
  "--fill-verbose",
  "--fill-verbose=true",
]);

export interface StandardRuleScanOutput {
  readonly inlineTexts: readonly GhInlineTextItem[];
  readonly fileRefs: readonly GhFileRefItem[];
  readonly rawRepos: readonly string[];
  readonly readsStdin: boolean;
  readonly fillsFromGit: boolean;
  readonly baseBranch?: string;
  readonly isOutbound: boolean;
}

interface StandardScanState {
  readonly inlineTexts: GhInlineTextItem[];
  readonly fileRefs: GhFileRefItem[];
  readonly positionals: string[];
  readonly rawRepos: string[];
  readonly textShortMap: ReadonlyMap<string, FlagSpec>;
  readonly fileShortSet: ReadonlySet<string>;
  readonly otherShortSet: ReadonlySet<string>;
  readsStdin: boolean;
  matchedAny: boolean;
  fillsFromGit: boolean;
  baseBranch: string | undefined;
  sawStandaloneHelp: boolean;
}

function recordFileFlagValue(label: string, val: string, state: StandardScanState): void {
  state.matchedAny = true;
  if (val === "-") state.readsStdin = true;
  else if (val.length > 0) state.fileRefs.push({ kind: "flag", label, pathText: val });
}

function stepStandardLongFlag(
  args: readonly string[],
  index: number,
  rule: SubcommandRule,
  state: StandardScanState,
): number {
  const repoMatch = matchValueFlag(args, index, ["--repo"], []);
  if (repoMatch !== null) {
    state.rawRepos.push(repoMatch.value);
    return repoMatch.nextIndex;
  }
  if (rule.fileFlag !== undefined) {
    const fileMatch = matchValueFlag(args, index, rule.fileFlag.long, []);
    if (fileMatch !== null) {
      recordFileFlagValue(rule.fileFlag.label, fileMatch.value, state);
      return fileMatch.nextIndex;
    }
  }
  for (const tf of rule.textFlags) {
    const matched = matchValueFlag(args, index, tf.long, []);
    if (matched !== null) {
      state.matchedAny = true;
      if (matched.value.length > 0) {
        state.inlineTexts.push({ kind: "flag", label: tf.label, text: matched.value });
      }
      return matched.nextIndex;
    }
  }
  if (rule.otherValueLong !== undefined) {
    const other = matchValueFlag(args, index, rule.otherValueLong, []);
    if (other !== null) return other.nextIndex;
  }
  return index + 1;
}

function applyShortClusterChar(params: {
  readonly args: readonly string[];
  readonly index: number;
  readonly arg: string;
  readonly pos: number;
  readonly ch: string;
  readonly rule: SubcommandRule;
  readonly state: StandardScanState;
}): number | null {
  const { args, index, arg, pos, ch, rule, state } = params;
  if (ch === "R") {
    const tail = extractShortClusterTail(args, index, arg, pos);
    state.rawRepos.push(tail.value);
    return tail.nextIdx;
  }
  if (rule.fileFlag !== undefined && state.fileShortSet.has(ch)) {
    const tail = extractShortClusterTail(args, index, arg, pos);
    recordFileFlagValue(rule.fileFlag.label, tail.value, state);
    return tail.nextIdx;
  }
  const tf = state.textShortMap.get(ch);
  if (tf !== undefined) {
    const tail = extractShortClusterTail(args, index, arg, pos);
    state.matchedAny = true;
    if (tail.value.length > 0) {
      state.inlineTexts.push({ kind: "flag", label: tf.label, text: tail.value });
    }
    return tail.nextIdx;
  }
  if (state.otherShortSet.has(ch)) {
    const tail = extractShortClusterTail(args, index, arg, pos);
    if (rule.supportsFill === true && ch === "B" && tail.value.length > 0) {
      state.baseBranch = tail.value;
    }
    return tail.nextIdx;
  }
  if (rule.supportsFill === true && ch === "f") {
    state.fillsFromGit = true;
    state.matchedAny = true;
  } else if (ch === "h") {
    state.sawStandaloneHelp = true;
  }
  return null;
}

function stepStandardShortCluster(
  args: readonly string[],
  index: number,
  arg: string,
  rule: SubcommandRule,
  state: StandardScanState,
): number {
  for (let pos = 1; pos < arg.length; pos += 1) {
    const ch = arg[pos];
    if (ch === undefined) break;
    const consumedNext = applyShortClusterChar({ args, index, arg, pos, ch, rule, state });
    if (consumedNext !== null) return consumedNext;
    if (!/^[A-Za-z]$/u.test(ch)) break;
  }
  return index + 1;
}

function stepStandardArg(
  args: readonly string[],
  index: number,
  arg: string,
  rule: SubcommandRule,
  state: StandardScanState,
): number {
  if (arg === "--help" || arg === "-h") {
    state.sawStandaloneHelp = true;
    return index + 1;
  }
  if (rule.supportsFill === true) {
    if (FILL_LONG_FLAGS.has(arg)) {
      state.fillsFromGit = true;
      state.matchedAny = true;
      return index + 1;
    }
    const baseMatch = matchValueFlag(args, index, ["--base"], ["B"]);
    if (baseMatch !== null) {
      if (baseMatch.value.length > 0) state.baseBranch = baseMatch.value;
      return baseMatch.nextIndex;
    }
  }
  if (arg.startsWith("--")) return stepStandardLongFlag(args, index, rule, state);
  if (arg.startsWith("-") && arg.length >= 2) {
    return stepStandardShortCluster(args, index, arg, rule, state);
  }
  state.positionals.push(arg);
  return index + 1;
}

function collectReleasePositionalAssets(state: StandardScanState): void {
  for (const rawAsset of state.positionals.slice(1)) {
    const hashIdx = rawAsset.indexOf("#");
    const pathText = hashIdx === -1 ? rawAsset : rawAsset.slice(0, hashIdx);
    const labelText = hashIdx === -1 ? "" : rawAsset.slice(hashIdx + 1);
    if (pathText.length > 0) {
      state.fileRefs.push({ kind: "release_asset", label: "release asset", pathText });
      state.matchedAny = true;
    }
    if (labelText.length > 0) {
      state.inlineTexts.push({ kind: "release_asset_label", label: "release asset label", text: labelText });
      state.matchedAny = true;
    }
  }
}

export function scanStandardGhRule(
  rest: readonly string[],
  rule: SubcommandRule,
  leadingRepos: readonly string[],
): StandardRuleScanOutput {
  const textShortMap = new Map<string, FlagSpec>();
  for (const tf of rule.textFlags) {
    for (const sc of tf.short) textShortMap.set(sc, tf);
  }
  const state: StandardScanState = {
    inlineTexts: [],
    fileRefs: [],
    positionals: [],
    rawRepos: [...leadingRepos],
    textShortMap,
    fileShortSet: new Set(rule.fileFlag?.short ?? []),
    otherShortSet: new Set(rule.otherValueShort ?? []),
    readsStdin: false,
    matchedAny: false,
    fillsFromGit: false,
    baseBranch: undefined,
    sawStandaloneHelp: false,
  };
  scanArgsWithDoubleDash(
    rest,
    (arg) => {
      state.positionals.push(arg);
    },
    (i, arg) => stepStandardArg(rest, i, arg, rule, state),
  );
  if (rule.positionalFilesAfterFirst === true && state.positionals.length > 1) {
    collectReleasePositionalAssets(state);
  }
  const hasPayload =
    state.inlineTexts.length > 0 ||
    state.fileRefs.length > 0 ||
    state.readsStdin ||
    state.fillsFromGit;
  const isOutbound =
    !(state.sawStandaloneHelp && !hasPayload) && (!rule.requireFlagMatch || state.matchedAny);
  return {
    inlineTexts: state.inlineTexts,
    fileRefs: state.fileRefs,
    rawRepos: state.rawRepos,
    readsStdin: state.readsStdin,
    fillsFromGit: state.fillsFromGit,
    ...(state.baseBranch !== undefined ? { baseBranch: state.baseBranch } : {}),
    isOutbound,
  };
}

export function scanLeadingGhFlags(
  args: readonly string[],
  start: number,
  rawRepos: string[],
):
  | { readonly ok: true; readonly index: number; readonly sawHelp: boolean }
  | { readonly ok: false; readonly badFlag: string } {
  let i = start;
  let sawHelp = false;
  while (i < args.length) {
    const arg = args[i];
    if (arg === undefined) return { ok: true, index: args.length, sawHelp };
    if (arg === "-h" || arg === "--help") {
      sawHelp = true;
      i += 1;
      continue;
    }
    const repo = matchValueFlag(args, i, ["--repo"], ["R"]);
    if (repo !== null) {
      rawRepos.push(repo.value);
      i = repo.nextIndex;
      continue;
    }
    if (arg.startsWith("-")) return { ok: false, badFlag: arg };
    return { ok: true, index: i, sawHelp };
  }
  return { ok: true, index: args.length, sawHelp };
}

export function scanRepoFlagsInRest(args: readonly string[]): readonly string[] {
  const found: string[] = [];
  scanArgsWithDoubleDash(
    args,
    () => undefined,
    (index, arg) => {
      const repoMatch = matchValueFlag(args, index, ["--repo"], ["R"], true);
      if (repoMatch !== null) {
        found.push(repoMatch.value);
        return repoMatch.nextIndex;
      }
      if (arg.startsWith("-") && !arg.startsWith("--") && arg.length > 2) {
        const rIdx = arg.indexOf("R", 1);
        if (rIdx !== -1 && /^[A-Za-z]+$/u.test(arg.slice(1, rIdx))) {
          const tail = extractShortClusterTail(args, index, arg, rIdx);
          found.push(tail.value);
          return tail.nextIdx;
        }
      }
      return index + 1;
    },
  );
  return found;
}
