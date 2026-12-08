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

/**
 * Safe read-only and local-auth subcommands allowed in `guard` mode (remote
 * write commands like `issue develop/pin/lock`, `pr ready/lock/update-branch`,
 * and `repo sync` are intentionally excluded). Note: `strict-allowlist` mode
 * enforces `GH_AI_ACCOUNT_ALLOWLIST` separately and rejects `auth:*`.
 */
export const GH_SAFE_READ_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "issue:list",
  "issue:view",
  "issue:status",
  "pr:list",
  "pr:view",
  "pr:status",
  "pr:checks",
  "pr:diff",
  "pr:checkout",
  "repo:view",
  "repo:list",
  "repo:clone",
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
  "auth:token",
  "auth:login",
  "auth:logout",
  "auth:refresh",
  "auth:setup-git",
  "auth:switch",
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

export const GH_POSITIONAL_REPO_SLUG_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "repo:view",
  "repo:clone",
]);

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

export function matchBooleanLongFlag(arg: string, names: ReadonlySet<string>): boolean {
  if (names.has(arg)) return true;
  const eqIdx = arg.indexOf("=");
  if (eqIdx <= 2) return false;
  const name = arg.slice(0, eqIdx);
  const val = arg.slice(eqIdx + 1);
  return names.has(name) && (val === "true" || val === "false");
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

export function collectPositionalUrlRepos(positionals: readonly string[], rawRepos: string[]): void {
  for (const pos of positionals) {
    if (/^https?:\/\//iu.test(pos)) rawRepos.push(pos);
  }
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

export function scanRepoTargetsInReadRest(
  args: readonly string[],
  acceptFirstPositionalSlug: boolean,
): readonly string[] {
  const found: string[] = [];
  const positionals: string[] = [];
  scanArgsWithDoubleDash(
    args,
    (pos) => { positionals.push(pos); },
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
      if (!arg.startsWith("-")) positionals.push(arg);
      return index + 1;
    },
  );
  if (acceptFirstPositionalSlug && positionals[0] !== undefined) {
    found.push(positionals[0]);
  } else {
    collectPositionalUrlRepos(positionals, found);
  }
  return found;
}
