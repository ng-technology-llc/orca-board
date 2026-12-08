export const GH_API_READ_METHODS: ReadonlySet<string> = new Set([
  "GET",
  "HEAD",
  "OPTIONS",
]);

export const GH_AI_ACCOUNT_ALLOWLIST: ReadonlySet<string> = new Set([
  "repo:view",
  "issue:list",
  "issue:view",
  "issue:create",
  "issue:comment",
  "issue:edit",
  "pr:list",
  "pr:view",
  "pr:checks",
  "pr:diff",
  "pr:create",
  "pr:comment",
  "pr:edit",
  "pr:review",
]);

export const GH_SAFE_READ_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "issue:list",
  "issue:view",
  "issue:status",
  "issue:develop",
  "issue:pin",
  "issue:unpin",
  "issue:lock",
  "issue:unlock",
  "pr:list",
  "pr:view",
  "pr:status",
  "pr:checks",
  "pr:diff",
  "pr:checkout",
  "pr:ready",
  "pr:lock",
  "pr:unlock",
  "pr:update-branch",
  "repo:view",
  "repo:list",
  "repo:clone",
  "repo:sync",
  "release:view",
  "release:list",
  "release:download",
  "release:verify",
  "release:verify-asset",
  "gist:list",
  "gist:view",
  "gist:clone",
  "run:list",
  "run:view",
  "run:watch",
  "run:download",
  "workflow:list",
  "workflow:view",
  "label:list",
  "search:code",
  "search:commits",
  "search:issues",
  "search:prs",
  "search:repos",
  "auth:status",
  "config:get",
  "config:list",
  "project:list",
  "project:view",
  "ruleset:list",
  "ruleset:view",
  "cache:list",
]);

export const GH_SAFE_ROOT_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "help",
  "status",
  "browse",
  "completion",
]);

export type GhPayloadLabelKind =
  | "flag"
  | "endpoint"
  | "api_field_file"
  | "release_asset"
  | "release_asset_label"
  | "gist_file";

export interface GhInlineTextItem {
  readonly kind: GhPayloadLabelKind;
  readonly label: string;
  readonly text: string;
}

export interface GhFileRefItem {
  readonly kind: GhPayloadLabelKind;
  readonly label: string;
  readonly pathText: string;
}

export interface FlagSpec {
  readonly label: string;
  readonly long: readonly string[];
  readonly short: readonly string[];
}

export interface SubcommandRule {
  readonly requireFlagMatch: boolean;
  readonly textFlags: readonly FlagSpec[];
  readonly fileFlag?: FlagSpec;
  readonly supportsFill?: boolean;
  readonly positionalFilesAfterFirst?: boolean;
  readonly otherValueLong?: readonly string[];
  readonly otherValueShort?: readonly string[];
}

const COMMON_VALUE_LONG = [
  "--repo",
  "--assignee",
  "--label",
  "--milestone",
  "--project",
  "--reviewer",
  "--template",
  "--base",
  "--head",
  "--recover",
  "--target",
  "--discussion-category",
  "--notes-start-tag",
] as const;

const COMMON_VALUE_SHORT = ["R", "a", "l", "m", "p", "r", "T", "B", "H"] as const;

const TITLE_AND_BODY_RULE: SubcommandRule = {
  requireFlagMatch: false,
  textFlags: [
    { label: "--title", long: ["--title"], short: ["t"] },
    { label: "--body", long: ["--body"], short: ["b"] },
  ],
  fileFlag: { label: "--body-file", long: ["--body-file"], short: ["F"] },
  otherValueLong: COMMON_VALUE_LONG,
  otherValueShort: COMMON_VALUE_SHORT,
};

const PR_CREATE_RULE: SubcommandRule = {
  ...TITLE_AND_BODY_RULE,
  supportsFill: true,
};

const COMMENT_ONLY_RULE: SubcommandRule = {
  requireFlagMatch: true,
  textFlags: [{ label: "--comment", long: ["--comment"], short: ["c"] }],
  otherValueLong: ["--repo", "--reason"],
  otherValueShort: ["R", "r"],
};

const RELEASE_RULE: SubcommandRule = {
  requireFlagMatch: false,
  textFlags: [
    { label: "--title", long: ["--title"], short: ["t"] },
    { label: "--notes", long: ["--notes"], short: ["n"] },
  ],
  fileFlag: { label: "--notes-file", long: ["--notes-file"], short: ["F"] },
  positionalFilesAfterFirst: true,
  otherValueLong: ["--repo", "--target", "--discussion-category", "--notes-start-tag"],
  otherValueShort: ["R"],
};

const RELEASE_UPLOAD_RULE: SubcommandRule = {
  requireFlagMatch: false,
  textFlags: [],
  positionalFilesAfterFirst: true,
  otherValueLong: ["--repo"],
  otherValueShort: ["R"],
};

export const STANDARD_GH_RULES: Readonly<Record<string, SubcommandRule>> = {
  "issue:create": TITLE_AND_BODY_RULE,
  "issue:new": TITLE_AND_BODY_RULE,
  "issue:comment": TITLE_AND_BODY_RULE,
  "issue:edit": TITLE_AND_BODY_RULE,
  "issue:close": COMMENT_ONLY_RULE,
  "issue:reopen": COMMENT_ONLY_RULE,
  "pr:create": PR_CREATE_RULE,
  "pr:comment": TITLE_AND_BODY_RULE,
  "pr:edit": TITLE_AND_BODY_RULE,
  "pr:review": TITLE_AND_BODY_RULE,
  "pr:close": COMMENT_ONLY_RULE,
  "pr:reopen": COMMENT_ONLY_RULE,
  "pr:merge": {
    requireFlagMatch: true,
    textFlags: [
      { label: "--subject", long: ["--subject"], short: ["t"] },
      { label: "--body", long: ["--body"], short: ["b"] },
    ],
    fileFlag: { label: "--body-file", long: ["--body-file"], short: ["F"] },
    otherValueLong: ["--repo", "--match-head-commit"],
    otherValueShort: ["R"],
  },
  "release:create": RELEASE_RULE,
  "release:new": RELEASE_RULE,
  "release:edit": { ...RELEASE_RULE, positionalFilesAfterFirst: false },
  "release:upload": RELEASE_UPLOAD_RULE,
};

function matchShortValueFlag(
  args: readonly string[],
  index: number,
  arg: string,
  shortChars: readonly string[],
  allowClusterTail: boolean,
): { readonly value: string; readonly nextIndex: number } | null {
  for (const sc of shortChars) {
    if (arg === `-${sc}`) return { value: args[index + 1] ?? "", nextIndex: index + 2 };
    if (arg.startsWith(`-${sc}=`)) return { value: arg.slice(3), nextIndex: index + 1 };
    if (arg.startsWith(`-${sc}`) && arg.length > 2) return { value: arg.slice(2), nextIndex: index + 1 };
    if (allowClusterTail && arg.length > 2 && arg.endsWith(sc) && /^[A-Za-z]+$/u.test(arg.slice(1))) {
      return { value: args[index + 1] ?? "", nextIndex: index + 2 };
    }
  }
  return null;
}

export function matchValueFlag(
  args: readonly string[],
  index: number,
  longNames: readonly string[],
  shortChars: readonly string[],
  allowClusterTail = false,
): { readonly value: string; readonly nextIndex: number } | null {
  const arg = args[index];
  if (arg === undefined) return null;
  for (const name of longNames) {
    if (arg === name) return { value: args[index + 1] ?? "", nextIndex: index + 2 };
    if (arg.startsWith(`${name}=`)) return { value: arg.slice(name.length + 1), nextIndex: index + 1 };
  }
  if (arg.startsWith("-") && !arg.startsWith("--") && arg.length >= 2) {
    return matchShortValueFlag(args, index, arg, shortChars, allowClusterTail);
  }
  return null;
}

export function extractShortClusterTail(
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

export function isRootHelpOrVersion(args: readonly string[]): boolean {
  return (
    args[0] === "help" ||
    args[0] === "--version" ||
    args[0] === "--help" ||
    args[0] === "-h"
  );
}

export function scanArgsWithDoubleDash(
  args: readonly string[],
  onPositional: (arg: string) => void,
  onArg: (index: number, arg: string) => number,
): void {
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; ) {
    const arg = args[i];
    if (arg === undefined) break;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      i += 1;
    } else if (afterDoubleDash) {
      onPositional(arg);
      i += 1;
    } else {
      i = onArg(i, arg);
    }
  }
}
