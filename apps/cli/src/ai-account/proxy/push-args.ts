import {
  GitBranchNameSchema,
  MachineCodeSchema,
  ProjectIdSchema,
  type GitBranchName,
  type MachineCode,
  type ProjectId,
} from "@orca-board/contract";
import {
  GIT_PUSH_DISALLOWED_LONG_FLAGS,
  resolveGitCommandSync,
  validateAiAccountGitPush,
  type AiAccountPushPlan,
  type EnvRecord,
  type GitCommandDecision,
} from "@orca-board/outbound-args";
import { formatBuiltinCommandHelp, invalidOptionFailure } from "../../api-definition/arg-router.ts";
import {
  CLI_DETAIL_I18N_KEYS,
  buildCliFailure,
  defaultCliTranslator,
  type CliFailure,
  type CliTranslator,
} from "../../shared/messages.ts";

export interface ParsedPushOptions {
  readonly projectId?: ProjectId;
  readonly branch?: GitBranchName;
  readonly remote?: string;
  readonly sourceRef?: string;
  readonly hasExplicitSource?: boolean;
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

export function disallowedPushFailure(detail: string, translator?: CliTranslator): CliFailure {
  return buildCliFailure({
    code: "FORBIDDEN",
    params: { identity: "role", procedure: `orca.push:${detail.slice(0, 60)}` },
    retryable: false,
    aiHint: "fix_input",
    detailKey: CLI_DETAIL_I18N_KEYS.PUSH_DISALLOWED_OPTION,
    ...(translator !== undefined ? { translator } : {}),
  });
}

function buildOptionsFromAiPushPlan(
  plan: AiAccountPushPlan,
  translator?: CliTranslator,
): PushCommandArgsResult {
  let branch: GitBranchName | undefined;
  if (plan.destinationBranch !== undefined && plan.destinationBranch !== "HEAD") {
    const parsed = GitBranchNameSchema.safeParse(plan.destinationBranch);
    if (!parsed.success) {
      return { ok: false, failure: invalidOptionFailure("branch", "invalid_branch", translator) };
    }
    branch = parsed.data;
  }
  return {
    ok: true,
    help: false,
    options: {
      forceWithLease: plan.forceWithLease,
      ...(plan.repoPath !== undefined ? { repoPath: plan.repoPath } : {}),
      ...(plan.remote !== undefined ? { remote: plan.remote } : {}),
      ...(plan.sourceRef !== undefined ? { sourceRef: plan.sourceRef } : {}),
      ...(plan.hasExplicitSource ? { hasExplicitSource: true } : {}),
      ...(branch !== undefined ? { branch } : {}),
    },
  };
}

export function validateAiPushDecisionToOptions(
  decision: GitCommandDecision,
  translator?: CliTranslator,
): PushCommandArgsResult {
  const validated = validateAiAccountGitPush(decision);
  if (!validated.ok) {
    return {
      ok: false,
      failure: disallowedPushFailure(`${validated.code}:${validated.detail}`, translator),
    };
  }
  if (validated.kind === "help") return { ok: true, help: true };
  return buildOptionsFromAiPushPlan(validated.plan, translator);
}

function parseFromGitPushArgs(
  rawArgs: readonly string[],
  translator?: CliTranslator,
  env?: EnvRecord,
): PushCommandArgsResult {
  const args = rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs;
  const decision = resolveGitCommandSync(args, {
    mode: "ai-account",
    ...(env !== undefined ? { env } : {}),
  });
  return validateAiPushDecisionToOptions(decision, translator);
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
  if (token === "--force-with-lease") {
    state.forceWithLease = true;
    return { ok: true, help: false, nextIdx: idx + 1 };
  }
  if (token === "-f" || token === "-d" || GIT_PUSH_DISALLOWED_LONG_FLAGS.has(token)) {
    return { ok: false, failure: disallowedPushFailure(token, translator) };
  }
  if (PUSH_VALUE_FLAGS.has(token)) {
    const val = args[idx + 1];
    if (val === undefined || val.length === 0 || val.startsWith("-")) {
      return { ok: false, failure: invalidOptionFailure(token.slice(2), "missing_value", translator) };
    }
    const err = applyPushValueFlag(token, val, state, translator);
    return err !== null ? { ok: false, failure: err } : { ok: true, help: false, nextIdx: idx + 2 };
  }
  if (token.startsWith("-")) {
    return { ok: false, failure: invalidOptionFailure(token, "unknown_option", translator) };
  }
  const b = GitBranchNameSchema.safeParse(token);
  if (!b.success) return { ok: false, failure: invalidOptionFailure("branch", "invalid_branch", translator) };
  state.branch = b.data;
  return { ok: true, help: false, nextIdx: idx + 1 };
}

export function parsePushCommandArgs(
  args: readonly string[],
  translator?: CliTranslator,
  env?: EnvRecord,
): PushCommandArgsResult {
  if (args[0] === "--from-git") {
    return parseFromGitPushArgs(args.slice(1), translator, env);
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
