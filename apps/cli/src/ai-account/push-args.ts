import {
  GitBranchNameSchema,
  MachineCodeSchema,
  ProjectIdSchema,
  type GitBranchName,
  type MachineCode,
  type ProjectId,
} from "@orca-board/contract";
import { formatBuiltinCommandHelp, invalidOptionFailure } from "../arg-router.ts";
import {
  CLI_DETAIL_I18N_KEYS,
  buildCliFailure,
  defaultCliTranslator,
  type CliFailure,
  type CliTranslator,
} from "../messages.ts";

export interface ParsedPushOptions {
  readonly projectId?: ProjectId;
  readonly branch?: GitBranchName;
  readonly repoPath?: string;
  readonly baseRef?: string;
  readonly machineCode?: MachineCode;
  readonly forceWithLease: boolean;
  readonly urlOverride?: string;
  readonly orcaHomeOverride?: string;
}

export type PushCommandArgsResult =
  | { readonly ok: true; readonly help: true }
  | { readonly ok: true; readonly help: false; readonly options: ParsedPushOptions }
  | { readonly ok: false; readonly failure: CliFailure };

const DISALLOWED_GIT_PUSH_FLAGS = new Set([
  "--tags", "--all", "--mirror", "--delete", "-d", "--prune", "-f", "--force", "--signed",
]);

const IGNORED_SAFE_GIT_PUSH_FLAGS = new Set([
  "-u", "--set-upstream", "--porcelain", "-q", "--quiet", "-v", "--verbose",
]);

const GIT_PRE_TWO_TOKEN_FLAGS = new Set(["-c", "--git-dir", "--work-tree"]);

const PUSH_VALUE_FLAGS = new Set([
  "--project", "--branch", "--repo", "--base", "--machine", "--url", "--orca-home",
]);

interface MutablePushState {
  projectId?: ProjectId;
  branch?: GitBranchName;
  repoPath?: string;
  baseRef?: string;
  machineCode?: MachineCode;
  forceWithLease: boolean;
  urlOverride?: string;
  orcaHomeOverride?: string;
}

function disallowedPushFailure(detail: string, translator?: CliTranslator): CliFailure {
  return buildCliFailure({
    code: "FORBIDDEN",
    params: { identity: "role", procedure: `orca.push:${detail.slice(0, 60)}` },
    retryable: false,
    aiHint: "fix_input",
    detailKey: CLI_DETAIL_I18N_KEYS.PUSH_DISALLOWED_OPTION,
    ...(translator !== undefined ? { translator } : {}),
  });
}

function normalizeRefspecBranch(raw: string): string | null {
  if (raw.startsWith(":") || raw.includes("refs/tags/") || raw.includes("refs/notes/")) {
    return null;
  }
  const dest = raw.includes(":") ? raw.slice(raw.indexOf(":") + 1) : raw;
  const cleaned = dest.startsWith("+") ? dest.slice(1) : dest;
  if (cleaned === "HEAD") return "HEAD";
  if (cleaned.startsWith("refs/heads/")) return cleaned.slice("refs/heads/".length);
  if (cleaned.startsWith("refs/")) return null;
  return cleaned;
}

function isRemoteUrlLike(token: string): boolean {
  return /^(?:https?:\/\/|ssh:\/\/|git@|file:\/\/|\/)/iu.test(token);
}

function skipGitLeadingFlags(args: readonly string[]): { readonly startIndex: number; readonly repoPath?: string } {
  let repoPath: string | undefined;
  let i = 0;
  while (i < args.length) {
    const tok = args[i] ?? "";
    if (tok === "-C") { repoPath = args[i + 1]; i += 2; continue; }
    if (GIT_PRE_TWO_TOKEN_FLAGS.has(tok)) { i += 2; continue; }
    if (tok === "push") { i += 1; break; }
    i += 1;
  }
  return { startIndex: i, ...(repoPath !== undefined ? { repoPath } : {}) };
}

function collectGitPushFlags(
  args: readonly string[],
  startIndex: number,
  translator?: CliTranslator,
):
  | { readonly ok: true; readonly help: true }
  | { readonly ok: true; readonly help: false; readonly forceWithLease: boolean; readonly positionals: readonly string[] }
  | { readonly ok: false; readonly failure: CliFailure } {
  let forceWithLease = false;
  const positionals: string[] = [];
  for (let i = startIndex; i < args.length; i += 1) {
    const tok = args[i] ?? "";
    if (tok === "-h" || tok === "--help") return { ok: true, help: true };
    if (tok === "--force-with-lease" || tok.startsWith("--force-with-lease=")) { forceWithLease = true; continue; }
    if (IGNORED_SAFE_GIT_PUSH_FLAGS.has(tok)) continue;
    if (DISALLOWED_GIT_PUSH_FLAGS.has(tok) || tok.startsWith("--push-option") || tok === "-o") {
      return { ok: false, failure: disallowedPushFailure(tok, translator) };
    }
    if (tok.startsWith("-")) {
      return { ok: false, failure: invalidOptionFailure(tok, "unsupported_git_push_flag", translator) };
    }
    positionals.push(tok);
  }
  return { ok: true, help: false, forceWithLease, positionals };
}

function parseFromGitPushArgs(
  rawArgs: readonly string[],
  translator?: CliTranslator,
): PushCommandArgsResult {
  const args = rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs;
  const leading = skipGitLeadingFlags(args);
  const collected = collectGitPushFlags(args, leading.startIndex, translator);
  if (!collected.ok || collected.help) return collected;
  const remote = collected.positionals[0];
  if (remote !== undefined && isRemoteUrlLike(remote)) {
    return { ok: false, failure: disallowedPushFailure(remote, translator) };
  }
  if (collected.positionals.length > 2) {
    return { ok: false, failure: disallowedPushFailure("multiple_refspecs", translator) };
  }
  const rawRef = collected.positionals[1];
  let branch: GitBranchName | undefined;
  if (rawRef !== undefined) {
    const normalized = normalizeRefspecBranch(rawRef);
    if (normalized === null) return { ok: false, failure: disallowedPushFailure(rawRef, translator) };
    if (normalized !== "HEAD") {
      const parsed = GitBranchNameSchema.safeParse(normalized);
      if (!parsed.success) return { ok: false, failure: invalidOptionFailure("branch", "invalid_branch", translator) };
      branch = parsed.data;
    }
  }
  return {
    ok: true,
    help: false,
    options: {
      forceWithLease: collected.forceWithLease,
      ...(leading.repoPath !== undefined ? { repoPath: leading.repoPath } : {}),
      ...(branch !== undefined ? { branch } : {}),
    },
  };
}

function applyPushValueFlag(
  flag: string,
  val: string,
  state: MutablePushState,
  translator?: CliTranslator,
): CliFailure | null {
  if (flag === "--project") {
    const p = ProjectIdSchema.safeParse(val);
    if (!p.success) return invalidOptionFailure("project", "invalid_project_id", translator);
    state.projectId = p.data;
    return null;
  }
  if (flag === "--branch") {
    const b = GitBranchNameSchema.safeParse(val);
    if (!b.success) return invalidOptionFailure("branch", "invalid_branch", translator);
    state.branch = b.data;
    return null;
  }
  if (flag === "--machine") {
    const m = MachineCodeSchema.safeParse(val);
    if (!m.success) return invalidOptionFailure("machine", "invalid_machine_code", translator);
    state.machineCode = m.data;
    return null;
  }
  if (flag === "--repo") state.repoPath = val;
  else if (flag === "--base") state.baseRef = val;
  else if (flag === "--url") state.urlOverride = val;
  else if (flag === "--orca-home") state.orcaHomeOverride = val;
  return null;
}

function consumeDirectPushToken(
  args: readonly string[],
  idx: number,
  state: MutablePushState,
  translator?: CliTranslator,
):
  | { readonly ok: true; readonly help: true }
  | { readonly ok: true; readonly help: false; readonly nextIdx: number }
  | { readonly ok: false; readonly failure: CliFailure } {
  const token = args[idx] ?? "";
  if (token === "-h" || token === "--help" || token === "help") return { ok: true, help: true };
  if (token === "--force-with-lease") { state.forceWithLease = true; return { ok: true, help: false, nextIdx: idx + 1 }; }
  if (DISALLOWED_GIT_PUSH_FLAGS.has(token)) return { ok: false, failure: disallowedPushFailure(token, translator) };
  if (PUSH_VALUE_FLAGS.has(token)) {
    const val = args[idx + 1];
    if (val === undefined || val.length === 0 || val.startsWith("-")) {
      return { ok: false, failure: invalidOptionFailure(token.slice(2), "missing_value", translator) };
    }
    const err = applyPushValueFlag(token, val, state, translator);
    return err !== null ? { ok: false, failure: err } : { ok: true, help: false, nextIdx: idx + 2 };
  }
  if (token.startsWith("-")) return { ok: false, failure: invalidOptionFailure(token, "unknown_option", translator) };
  const b = GitBranchNameSchema.safeParse(token);
  if (!b.success) return { ok: false, failure: invalidOptionFailure("branch", "invalid_branch", translator) };
  state.branch = b.data;
  return { ok: true, help: false, nextIdx: idx + 1 };
}

export function parsePushCommandArgs(
  args: readonly string[],
  translator?: CliTranslator,
): PushCommandArgsResult {
  if (args[0] === "--from-git") {
    return parseFromGitPushArgs(args.slice(1), translator);
  }
  const state: MutablePushState = { forceWithLease: false };
  let idx = 0;
  while (idx < args.length) {
    const step = consumeDirectPushToken(args, idx, state, translator);
    if (!step.ok || step.help) return step;
    idx = step.nextIdx;
  }
  return { ok: true, help: false, options: { ...state } };
}

export function formatPushHelp(
  contractVersion: string,
  translator: CliTranslator = defaultCliTranslator,
): string {
  return formatBuiltinCommandHelp(
    "push [options] [branch]",
    CLI_DETAIL_I18N_KEYS.COMMAND_PUSH_SUMMARY,
    [
      `  --project <id>       ${translator(CLI_DETAIL_I18N_KEYS.OPTION_PUSH_PROJECT)}`,
      `  --branch <name>      ${translator(CLI_DETAIL_I18N_KEYS.OPTION_PUSH_BRANCH)}`,
      `  --repo <dir>         ${translator(CLI_DETAIL_I18N_KEYS.OPTION_PUSH_REPO)}`,
      `  --base <ref>         ${translator(CLI_DETAIL_I18N_KEYS.OPTION_PUSH_BASE)}`,
      `  --force-with-lease   ${translator(CLI_DETAIL_I18N_KEYS.OPTION_PUSH_FORCE_WITH_LEASE)}`,
      `  --url <url>          ${translator(CLI_DETAIL_I18N_KEYS.OPTION_URL)}`,
      `  --orca-home <dir>    ${translator(CLI_DETAIL_I18N_KEYS.OPTION_ORCA_HOME)}`,
    ],
    contractVersion,
    translator,
  );
}
