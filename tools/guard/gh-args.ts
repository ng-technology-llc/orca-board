import { ArgvSchema } from "../guard-shared.ts";
import { inspectGhApiArgs, inspectGhGistArgs } from "./gh-api-gist-args.ts";
import {
  NOT_OUTBOUND,
  STANDARD_RULES,
  isRootHelpOrVersion,
  matchValueFlag,
  scanArgsWithDoubleDash,
  skipLeadingGlobalFlags,
  type FileRefItem,
  type FlagSpec,
  type InlineTextItem,
  type OutboundCommandPlan,
  type SubcommandRule,
} from "./gh-rules.ts";

export type { OutboundCommandPlan };

const FILL_LONG_FLAGS = new Set([
  "--fill",
  "--fill=true",
  "--fill-first",
  "--fill-first=true",
  "--fill-verbose",
  "--fill-verbose=true",
]);

interface StandardScanState {
  readonly inlineTexts: InlineTextItem[];
  readonly fileRefs: FileRefItem[];
  readonly positionals: string[];
  readonly textShortMap: ReadonlyMap<string, FlagSpec>;
  readonly fileShortSet: ReadonlySet<string>;
  readonly otherShortSet: ReadonlySet<string>;
  readsStdin: boolean;
  matchedAny: boolean;
  fillsFromGit: boolean;
  baseBranch: string | undefined;
  sawStandaloneHelp: boolean;
}

function recordFileFlagValue(
  label: string,
  val: string,
  state: StandardScanState,
): void {
  state.matchedAny = true;
  if (val === "-") state.readsStdin = true;
  else if (val.length > 0) state.fileRefs.push({ label, pathText: val });
}

function stepStandardLongFlag(
  args: readonly string[],
  index: number,
  rule: SubcommandRule,
  state: StandardScanState,
): number {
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
      if (matched.value.length > 0) state.inlineTexts.push({ label: tf.label, text: matched.value });
      return matched.nextIndex;
    }
  }
  if (rule.otherValueLong !== undefined) {
    const other = matchValueFlag(args, index, rule.otherValueLong, []);
    if (other !== null) return other.nextIndex;
  }
  return index + 1;
}

function extractShortClusterTail(
  args: readonly string[],
  index: number,
  arg: string,
  pos: number,
): { readonly value: string; readonly nextIdx: number } {
  if (pos < arg.length - 1) {
    const value = pos === 1 && arg[2] === "=" ? arg.slice(3) : arg.slice(pos + 1);
    return { value, nextIdx: index + 1 };
  }
  return { value: args[index + 1] ?? "", nextIdx: index + 2 };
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
  if (rule.fileFlag !== undefined && state.fileShortSet.has(ch)) {
    const tail = extractShortClusterTail(args, index, arg, pos);
    recordFileFlagValue(rule.fileFlag.label, tail.value, state);
    return tail.nextIdx;
  }
  const tf = state.textShortMap.get(ch);
  if (tf !== undefined) {
    const tail = extractShortClusterTail(args, index, arg, pos);
    state.matchedAny = true;
    if (tail.value.length > 0) state.inlineTexts.push({ label: tf.label, text: tail.value });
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
    if (!/^[A-Za-z]$/.test(ch)) break;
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
      state.fileRefs.push({ label: "release 附件", pathText });
      state.matchedAny = true;
    }
    if (labelText.length > 0) {
      state.inlineTexts.push({ label: "release 附件标签", text: labelText });
      state.matchedAny = true;
    }
  }
}

function finalizeStandardPlan(
  summary: string,
  rule: SubcommandRule,
  state: StandardScanState,
): OutboundCommandPlan {
  if (rule.positionalFilesAfterFirst === true && state.positionals.length > 1) {
    collectReleasePositionalAssets(state);
  }
  const hasPayload =
    state.inlineTexts.length > 0 ||
    state.fileRefs.length > 0 ||
    state.readsStdin ||
    state.fillsFromGit;
  if ((state.sawStandaloneHelp && !hasPayload) || (rule.requireFlagMatch && !state.matchedAny)) {
    return NOT_OUTBOUND;
  }
  return {
    isOutbound: true,
    summary,
    inlineTexts: state.inlineTexts,
    fileRefs: state.fileRefs,
    readsStdin: state.readsStdin,
    ...(state.fillsFromGit ? { fillsFromGit: true } : {}),
    ...(state.baseBranch !== undefined ? { baseBranch: state.baseBranch } : {}),
  };
}

function inspectStandardRule(
  summary: string,
  args: readonly string[],
  rule: SubcommandRule,
): OutboundCommandPlan {
  const textShortMap = new Map<string, FlagSpec>();
  for (const tf of rule.textFlags) {
    for (const sc of tf.short) textShortMap.set(sc, tf);
  }
  const state: StandardScanState = {
    inlineTexts: [],
    fileRefs: [],
    positionals: [],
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
    args,
    (arg) => {
      state.positionals.push(arg);
    },
    (i, arg) => stepStandardArg(args, i, arg, rule, state),
  );
  return finalizeStandardPlan(summary, rule, state);
}

/**
 * 按 gh 参数数组判断是否属于「往 GitHub 发文字」，并提取待检查的内联文字、引用文件与标准输入标记。
 */
export function analyzeGhArgs(
  rawArgs: readonly string[],
  stdinIsTTY = true,
): OutboundCommandPlan {
  const args = ArgvSchema.parse(rawArgs);
  if (args.length === 0 || isRootHelpOrVersion(args)) return NOT_OUTBOUND;

  const groupIdx = skipLeadingGlobalFlags(args, 0);
  const group = args[groupIdx];
  if (group === undefined) return NOT_OUTBOUND;
  if (group === "api") return inspectGhApiArgs(args.slice(groupIdx + 1));

  const actionIdx = skipLeadingGlobalFlags(args, groupIdx + 1);
  const action = args[actionIdx];
  if (action === undefined) return NOT_OUTBOUND;
  const rest = args.slice(actionIdx + 1);

  if (group === "gist" && (action === "create" || action === "new" || action === "edit")) {
    return inspectGhGistArgs(action, rest, stdinIsTTY);
  }
  const rule = STANDARD_RULES[`${group}:${action}`];
  return rule !== undefined ? inspectStandardRule(`gh ${group} ${action}`, rest, rule) : NOT_OUTBOUND;
}
