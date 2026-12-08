import {
  GH_API_READ_METHODS,
  matchValueFlag,
  scanArgsWithDoubleDash,
  type GhFileRefItem,
  type GhInlineTextItem,
} from "./rules.ts";

export interface RawGhOutboundExtract {
  readonly isOutbound: boolean;
  readonly summary: string;
  readonly inlineTexts: readonly GhInlineTextItem[];
  readonly fileRefs: readonly GhFileRefItem[];
  readonly readsStdin: boolean;
  readonly rawRepos: readonly string[];
}

interface ApiScanState {
  explicitMethod: string | undefined;
  hasWritePayload: boolean;
  hasHeader: boolean;
  readsStdin: boolean;
  sawStandaloneHelp: boolean;
  readonly inlineTexts: GhInlineTextItem[];
  readonly endpoints: string[];
  readonly fileRefs: GhFileRefItem[];
  readonly rawRepos: string[];
}

function recordApiFieldValue(rawValue: string, state: ApiScanState): void {
  const eq = rawValue.indexOf("=");
  const val = eq === -1 ? rawValue : rawValue.slice(eq + 1);
  if (val.startsWith("@")) {
    const target = val.slice(1);
    if (target === "-") state.readsStdin = true;
    else if (target.length > 0) {
      state.fileRefs.push({ kind: "api_field_file", label: "-F @file", pathText: target });
    }
  } else if (rawValue.length > 0) {
    state.inlineTexts.push({ kind: "flag", label: "--field", text: rawValue });
  }
}

function stepApiPayloadFlags(
  args: readonly string[],
  index: number,
  state: ApiScanState,
): number | null {
  const inputFlag = matchValueFlag(args, index, ["--input"], []);
  if (inputFlag !== null) {
    state.hasWritePayload = true;
    if (inputFlag.value === "-") state.readsStdin = true;
    else if (inputFlag.value.length > 0) {
      state.fileRefs.push({ kind: "flag", label: "--input", pathText: inputFlag.value });
    }
    return inputFlag.nextIndex;
  }
  const fieldFlag = matchValueFlag(args, index, ["--field"], ["F"]);
  if (fieldFlag !== null) {
    state.hasWritePayload = true;
    recordApiFieldValue(fieldFlag.value, state);
    return fieldFlag.nextIndex;
  }
  const rawFieldFlag = matchValueFlag(args, index, ["--raw-field"], ["f"]);
  if (rawFieldFlag !== null) {
    state.hasWritePayload = true;
    if (rawFieldFlag.value.length > 0) {
      state.inlineTexts.push({ kind: "flag", label: "--raw-field", text: rawFieldFlag.value });
    }
    return rawFieldFlag.nextIndex;
  }
  return null;
}

function stepApiArg(args: readonly string[], index: number, arg: string, state: ApiScanState): number {
  if (arg === "--help" || arg === "-h") {
    state.sawStandaloneHelp = true;
    return index + 1;
  }
  const methodFlag = matchValueFlag(args, index, ["--method"], ["X"]);
  if (methodFlag !== null) {
    state.explicitMethod = methodFlag.value.trim().toUpperCase();
    return methodFlag.nextIndex;
  }
  const headerFlag = matchValueFlag(args, index, ["--header"], ["H"]);
  if (headerFlag !== null) {
    state.hasHeader = true;
    if (headerFlag.value.length > 0) {
      state.inlineTexts.push({ kind: "flag", label: "--header", text: headerFlag.value });
    }
    return headerFlag.nextIndex;
  }
  const payloadNext = stepApiPayloadFlags(args, index, state);
  if (payloadNext !== null) return payloadNext;

  const other = matchValueFlag(
    args,
    index,
    ["--cache", "--hostname", "--jq", "--preview", "--template"],
    ["q", "p", "t"],
  );
  if (other !== null) return other.nextIndex;
  if (!arg.startsWith("-")) state.endpoints.push(arg);
  return index + 1;
}

export function inspectGhApiArgs(args: readonly string[]): RawGhOutboundExtract {
  const state: ApiScanState = {
    explicitMethod: undefined,
    hasWritePayload: false,
    hasHeader: false,
    readsStdin: false,
    sawStandaloneHelp: false,
    inlineTexts: [],
    endpoints: [],
    fileRefs: [],
    rawRepos: [],
  };
  scanArgsWithDoubleDash(
    args,
    (arg) => {
      state.endpoints.push(arg);
    },
    (i, arg) => stepApiArg(args, i, arg, state),
  );
  const effectiveMethod =
    state.explicitMethod !== undefined && state.explicitMethod.length > 0
      ? state.explicitMethod
      : state.hasWritePayload
        ? "POST"
        : "GET";
  const hasQueryEndpoint = state.endpoints.some((e) => e.includes("?"));
  const isWrite = !GH_API_READ_METHODS.has(effectiveMethod);
  if (!isWrite && !state.hasHeader && !hasQueryEndpoint) {
    return {
      isOutbound: false,
      summary: "",
      inlineTexts: [],
      fileRefs: [],
      readsStdin: false,
      rawRepos: state.rawRepos,
    };
  }
  return {
    isOutbound: true,
    summary: `gh api (${effectiveMethod})`,
    inlineTexts: [
      ...state.endpoints.map((ep): GhInlineTextItem => ({ kind: "endpoint", label: "endpoint", text: ep })),
      ...state.inlineTexts,
    ],
    fileRefs: state.fileRefs,
    readsStdin: state.readsStdin,
    rawRepos: state.rawRepos,
  };
}

interface GistScanState {
  readsStdin: boolean;
  sawStandaloneHelp: boolean;
  readonly inlineTexts: GhInlineTextItem[];
  readonly fileRefs: GhFileRefItem[];
}

function stepGistFlag(
  action: "create" | "new" | "edit",
  args: readonly string[],
  index: number,
  arg: string,
  state: GistScanState,
): number | null {
  if (arg === "--help" || arg === "-h") {
    state.sawStandaloneHelp = true;
    return index + 1;
  }
  const desc = matchValueFlag(args, index, ["--desc"], ["d"]);
  if (desc !== null) {
    if (desc.value.length > 0) state.inlineTexts.push({ kind: "flag", label: "--desc", text: desc.value });
    return desc.nextIndex;
  }
  const fname = matchValueFlag(args, index, ["--filename"], ["f"]);
  if (fname !== null) {
    if (fname.value.length > 0) {
      state.inlineTexts.push({ kind: "flag", label: "--filename", text: fname.value });
    }
    return fname.nextIndex;
  }
  if (action !== "edit") return null;
  const add = matchValueFlag(args, index, ["--add"], ["a"]);
  if (add !== null) {
    if (add.value === "-") state.readsStdin = true;
    else if (add.value.length > 0) {
      state.fileRefs.push({ kind: "flag", label: "--add", pathText: add.value });
    }
    return add.nextIndex;
  }
  const rem = matchValueFlag(args, index, ["--remove"], ["r"]);
  return rem !== null ? rem.nextIndex : null;
}

function collectGistTargets(
  action: "create" | "new" | "edit",
  positionals: readonly string[],
  stdinIsTTY: boolean,
  state: GistScanState,
): void {
  const fileTargets = action === "edit" ? positionals.slice(1, 2) : positionals;
  if (action !== "edit" && fileTargets.length === 0) {
    if (!stdinIsTTY) state.readsStdin = true;
    return;
  }
  for (const target of fileTargets) {
    if (target === "-") state.readsStdin = true;
    else if (target.length > 0) {
      state.fileRefs.push({ kind: "gist_file", label: "gist file", pathText: target });
    }
  }
}

export function inspectGhGistArgs(
  action: "create" | "new" | "edit",
  args: readonly string[],
  stdinIsTTY: boolean,
): RawGhOutboundExtract {
  const state: GistScanState = {
    readsStdin: false,
    sawStandaloneHelp: false,
    inlineTexts: [],
    fileRefs: [],
  };
  const positionals: string[] = [];
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; ) {
    const arg = args[i];
    if (arg === undefined) break;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      i += 1;
      continue;
    }
    const flagNext = afterDoubleDash ? null : stepGistFlag(action, args, i, arg, state);
    if (flagNext !== null) {
      i = flagNext;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-") && arg !== "-") {
      i += 1;
      continue;
    }
    positionals.push(arg);
    i += 1;
  }
  collectGistTargets(action, positionals, stdinIsTTY, state);
  if (state.sawStandaloneHelp && state.inlineTexts.length === 0 && state.fileRefs.length === 0 && !state.readsStdin) {
    return { isOutbound: false, summary: "", inlineTexts: [], fileRefs: [], readsStdin: false, rawRepos: [] };
  }
  return {
    isOutbound: true,
    summary: `gh gist ${action}`,
    inlineTexts: state.inlineTexts,
    fileRefs: state.fileRefs,
    readsStdin: state.readsStdin,
    rawRepos: [],
  };
}
