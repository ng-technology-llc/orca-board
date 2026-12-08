import {
  DISALLOWED_AI_PUSH_LONG_FLAGS,
  GIT_PUSH_BOOLEAN_LONG_FLAGS,
  GIT_PUSH_DISALLOWED_LONG_FLAGS,
  GIT_PUSH_VALUE_FLAGS,
  SAFE_AI_PUSH_FLAGS,
} from "./constants.ts";

export interface PushParseState {
  readonly sanitizedPushArgs: string[];
  readonly positionals: string[];
  readonly pushOptions: string[];
  readonly disallowedAiFlags: string[];
  readonly unknownFlags: string[];
  skipRepoHook: boolean;
  afterDoubleDash: boolean;
  repoFlagValue: string | undefined;
  force: boolean;
  forceWithLease: boolean;
  forceIfIncludes: boolean;
  delete: boolean;
  tags: boolean;
  all: boolean;
  mirror: boolean;
  prune: boolean;
  signed: boolean;
  dryRun: boolean;
  setUpstream: boolean;
}

export type PushStepResult =
  | { readonly kind: "next"; readonly index: number }
  | { readonly kind: "help" }
  | {
      readonly kind: "deny";
      readonly code: "disallowed_push_flag" | "unrecognized_push_flag";
      readonly detail: string;
    };

export function createInitialPushState(): PushParseState {
  return {
    sanitizedPushArgs: [],
    positionals: [],
    pushOptions: [],
    disallowedAiFlags: [],
    unknownFlags: [],
    skipRepoHook: false,
    afterDoubleDash: false,
    repoFlagValue: undefined,
    force: false,
    forceWithLease: false,
    forceIfIncludes: false,
    delete: false,
    tags: false,
    all: false,
    mirror: false,
    prune: false,
    signed: false,
    dryRun: false,
    setUpstream: false,
  };
}

const SAFE_SHORT_PUSH_FLAGS = new Set(["q", "v", "4", "6"]);

function consumeShortPushOptionO(
  pushArgs: readonly string[],
  index: number,
  arg: string,
  pos: number,
  state: PushParseState,
): PushStepResult {
  state.disallowedAiFlags.push("-o");
  state.sanitizedPushArgs.push(arg);
  if (pos < arg.length - 1) {
    state.pushOptions.push(arg.slice(pos + 1));
    return { kind: "next", index: index + 1 };
  }
  const val = pushArgs[index + 1];
  if (val !== undefined) {
    state.sanitizedPushArgs.push(val);
    state.pushOptions.push(val);
    return { kind: "next", index: index + 2 };
  }
  return { kind: "next", index: index + 1 };
}

function recordShortPushChar(ch: string, state: PushParseState): boolean {
  if (ch === "f") {
    state.force = true;
    state.disallowedAiFlags.push("-f");
    return true;
  }
  if (ch === "d") {
    state.delete = true;
    state.disallowedAiFlags.push("-d");
    return true;
  }
  if (ch === "n") {
    state.dryRun = true;
    state.disallowedAiFlags.push("-n");
    return true;
  }
  if (ch === "u") {
    state.setUpstream = true;
    return true;
  }
  return SAFE_SHORT_PUSH_FLAGS.has(ch);
}

export function stepShortPushCluster(
  pushArgs: readonly string[],
  index: number,
  arg: string,
  state: PushParseState,
): PushStepResult {
  for (let pos = 1; pos < arg.length; pos += 1) {
    const ch = arg[pos];
    if (ch === undefined) break;
    if (ch === "h") return { kind: "help" };
    if (ch === "o") return consumeShortPushOptionO(pushArgs, index, arg, pos, state);
    if (!recordShortPushChar(ch, state)) {
      return { kind: "deny", code: "unrecognized_push_flag", detail: `-${ch}` };
    }
  }
  state.sanitizedPushArgs.push(arg);
  return { kind: "next", index: index + 1 };
}

function recordLongBooleanPushFlag(arg: string, state: PushParseState): void {
  if (arg === "--verify") state.skipRepoHook = false;
  else if (arg === "--force-with-lease") state.forceWithLease = true;
  else if (arg === "--force-if-includes") state.forceIfIncludes = true;
  else if (arg === "--set-upstream") state.setUpstream = true;
  else if (arg === "--force") state.force = true;
  else if (arg === "--delete") state.delete = true;
  else if (arg === "--tags") state.tags = true;
  else if (arg === "--all" || arg === "--branches") state.all = true;
  else if (arg === "--mirror") state.mirror = true;
  else if (arg === "--prune") state.prune = true;
  else if (arg === "--signed") state.signed = true;
  else if (arg === "--dry-run") state.dryRun = true;

  if (DISALLOWED_AI_PUSH_LONG_FLAGS.has(arg)) state.disallowedAiFlags.push(arg);
  else if (!SAFE_AI_PUSH_FLAGS.has(arg) && arg !== "--verify") state.unknownFlags.push(arg);
}

function stepLongEqualsPushFlag(arg: string, index: number, state: PushParseState): PushStepResult | null {
  const eqIdx = arg.indexOf("=");
  if (eqIdx <= 2) return null;
  const name = arg.slice(0, eqIdx);
  const val = arg.slice(eqIdx + 1);
  if (GIT_PUSH_DISALLOWED_LONG_FLAGS.has(name)) {
    return { kind: "deny", code: "disallowed_push_flag", detail: arg };
  }
  if (name === "--repo") {
    state.repoFlagValue = val;
    state.sanitizedPushArgs.push(arg);
    return { kind: "next", index: index + 1 };
  }
  if (name === "--push-option") {
    state.pushOptions.push(val);
    state.disallowedAiFlags.push(arg);
    state.sanitizedPushArgs.push(arg);
    return { kind: "next", index: index + 1 };
  }
  if (name === "--force-with-lease") {
    state.forceWithLease = true;
    state.sanitizedPushArgs.push(arg);
    return { kind: "next", index: index + 1 };
  }
  if (name === "--signed" || name === "--recurse-submodules") {
    if (name === "--signed") state.signed = true;
    state.disallowedAiFlags.push(arg);
    state.sanitizedPushArgs.push(arg);
    return { kind: "next", index: index + 1 };
  }
  return { kind: "deny", code: "unrecognized_push_flag", detail: arg };
}

export function stepLongPushFlag(
  pushArgs: readonly string[],
  index: number,
  arg: string,
  state: PushParseState,
): PushStepResult {
  if (arg === "--help") return { kind: "help" };
  if (arg === "--no-verify") {
    state.skipRepoHook = true;
    state.disallowedAiFlags.push(arg);
    return { kind: "next", index: index + 1 };
  }
  if (GIT_PUSH_DISALLOWED_LONG_FLAGS.has(arg)) {
    return { kind: "deny", code: "disallowed_push_flag", detail: arg };
  }
  const eqRes = stepLongEqualsPushFlag(arg, index, state);
  if (eqRes !== null) return eqRes;

  if (GIT_PUSH_VALUE_FLAGS.has(arg)) {
    if (arg !== "--repo") state.disallowedAiFlags.push(arg);
    state.sanitizedPushArgs.push(arg);
    const val = pushArgs[index + 1];
    if (val === undefined) return { kind: "next", index: index + 1 };
    state.sanitizedPushArgs.push(val);
    if (arg === "--repo") state.repoFlagValue = val;
    if (arg === "--push-option") state.pushOptions.push(val);
    return { kind: "next", index: index + 2 };
  }
  if (GIT_PUSH_BOOLEAN_LONG_FLAGS.has(arg)) {
    recordLongBooleanPushFlag(arg, state);
    state.sanitizedPushArgs.push(arg);
    return { kind: "next", index: index + 1 };
  }
  return { kind: "deny", code: "unrecognized_push_flag", detail: arg };
}
