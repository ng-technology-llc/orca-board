import {
  GitBranchNameSchema,
  GithubProxyOutputSchema,
  ProjectIdSchema,
  deriveRemoteProjectId,
  type BearerToken,
  type GithubProxyOperation,
  type GithubProxyOutput,
  type ProjectId,
} from "@orca-board/contract";
import { formatBuiltinCommandHelp, invalidOptionFailure } from "../arg-router.ts";
import { callParsedContractProcedure, type CliFetchFn } from "../client.ts";
import type { ReadFileOutcome } from "../fs-defaults.ts";
import {
  CLI_DETAIL_I18N_KEYS,
  defaultCliTranslator,
  type CliFailure,
  type CliTranslator,
} from "../messages.ts";
import type { ServicePlatformAdapter } from "../service-platform.ts";
import { parseGhCliToProxyPlan, type ParsedGhOperationPlan } from "./gh-proxy-parser.ts";
import { buildFrontGateClientOptions, resolveGitMetadata } from "./push-command.ts";

export type GhCommandArgsResult =
  | { readonly ok: true; readonly help: true }
  | {
      readonly ok: true;
      readonly help: false;
      readonly projectId?: ProjectId;
      readonly urlOverride?: string;
      readonly orcaHomeOverride?: string;
      readonly ghArgs: readonly string[];
    }
  | { readonly ok: false; readonly failure: CliFailure };

interface MutableGhOptionState {
  projectId?: ProjectId;
  urlOverride?: string;
  orcaHomeOverride?: string;
}

function applyGhOptionFlag(
  tok: string,
  val: string | undefined,
  state: MutableGhOptionState,
  translator?: CliTranslator,
): CliFailure | null {
  if (val === undefined || val.length === 0 || val.startsWith("-")) {
    return invalidOptionFailure(tok.slice(2), "missing_value", translator);
  }
  if (tok === "--project") {
    const parsed = ProjectIdSchema.safeParse(val);
    if (!parsed.success) return invalidOptionFailure("project", "invalid_project_id", translator);
    state.projectId = parsed.data;
    return null;
  }
  if (tok === "--url") state.urlOverride = val;
  else state.orcaHomeOverride = val;
  return null;
}

export function parseGhCommandArgs(
  args: readonly string[],
  translator?: CliTranslator,
): GhCommandArgsResult {
  const state: MutableGhOptionState = {};
  let idx = 0;
  while (idx < args.length) {
    const tok = args[idx] ?? "";
    if (tok === "--") { idx += 1; break; }
    if (tok === "-h" || tok === "--help") return { ok: true, help: true };
    if (tok !== "--project" && tok !== "--url" && tok !== "--orca-home") break;
    const err = applyGhOptionFlag(tok, args[idx + 1], state, translator);
    if (err !== null) return { ok: false, failure: err };
    idx += 2;
  }
  const ghArgs = args.slice(idx);
  if (ghArgs.length === 0) return { ok: true, help: true };
  return { ok: true, help: false, ...state, ghArgs };
}

function applyResolvedBody(op: GithubProxyOperation, body: string): GithubProxyOperation {
  switch (op.action) {
    case "issue_create": return { ...op, body };
    case "issue_comment": return { ...op, body };
    case "issue_edit": return { ...op, body };
    case "pr_create": return { ...op, body };
    case "pr_comment": return { ...op, body };
    case "pr_edit": return { ...op, body };
    case "pr_review": return { ...op, body };
    case "issue_list":
    case "issue_view":
    case "pr_list":
    case "pr_view":
    case "pr_checks":
    case "pr_diff":
    case "repo_view":
      return op;
  }
}

export interface ExecuteGhCommandOptions {
  readonly ghArgs: readonly string[];
  readonly projectId?: ProjectId;
  readonly apiBaseUrl: string;
  readonly token: BearerToken;
  readonly contractVersion: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly adapter: ServicePlatformAdapter;
  readonly readFileOutcome: (filePath: string) => Promise<ReadFileOutcome>;
  readonly readStdin?: () => Promise<string>;
  readonly fetchImpl?: CliFetchFn;
  readonly translator?: CliTranslator;
  readonly gitBin?: string;
}

async function loadBodyFileText(
  bodyFile: string,
  readFileOutcome: (filePath: string) => Promise<ReadFileOutcome>,
  readStdin?: () => Promise<string>,
  translator?: CliTranslator,
): Promise<{ readonly ok: true; readonly text: string } | { readonly ok: false; readonly failure: CliFailure }> {
  if (bodyFile === "-") {
    if (readStdin === undefined) return { ok: false, failure: invalidOptionFailure("body-file", "stdin_unavailable", translator) };
    return { ok: true, text: await readStdin() };
  }
  const read = await readFileOutcome(bodyFile);
  if (!read.ok) return { ok: false, failure: invalidOptionFailure("body-file", "unreadable_body_file", translator) };
  return { ok: true, text: read.text };
}

async function resolveProjectAndOperation(
  params: ExecuteGhCommandOptions,
  plan: ParsedGhOperationPlan,
  gitMeta: { readonly repoPath: string | null; readonly branch: string | null; readonly remoteUrl: string | null },
): Promise<
  | { readonly ok: true; readonly projectId: ProjectId; readonly operation: GithubProxyOperation }
  | { readonly ok: false; readonly failure: CliFailure }
> {
  let op = plan.operation;
  if (plan.bodyFile !== undefined) {
    const bodyRes = await loadBodyFileText(plan.bodyFile, params.readFileOutcome, params.readStdin, params.translator);
    if (!bodyRes.ok) return bodyRes;
    op = applyResolvedBody(op, bodyRes.text);
  }
  if (plan.needsHeadBranch === true && op.action === "pr_create") {
    const headParsed = GitBranchNameSchema.safeParse(gitMeta.branch ?? "");
    if (!headParsed.success) {
      return { ok: false, failure: invalidOptionFailure("head", "cannot_resolve_branch", params.translator) };
    }
    op = { ...op, head: headParsed.data };
  }
  const envProject = params.env["ORCA_PROJECT_ID"]?.trim();
  const derivedProject = gitMeta.remoteUrl !== null ? deriveRemoteProjectId(gitMeta.remoteUrl) : null;
  const parsedProject = ProjectIdSchema.safeParse(params.projectId ?? envProject ?? derivedProject ?? "");
  if (!parsedProject.success) {
    return { ok: false, failure: invalidOptionFailure("project", "cannot_resolve_project_id", params.translator) };
  }
  if (plan.targetRepo !== undefined) {
    const targetProject = deriveRemoteProjectId(`https://${plan.targetRepo.canonical}.git`);
    if (targetProject !== parsedProject.data) {
      return { ok: false, failure: invalidOptionFailure("repo", "repo_mismatch", params.translator) };
    }
  }
  return { ok: true, projectId: parsedProject.data, operation: op };
}

export async function executeGhCommand(
  params: ExecuteGhCommandOptions,
): Promise<
  | { readonly ok: true; readonly blocked: boolean; readonly output: GithubProxyOutput }
  | { readonly ok: false; readonly failure: CliFailure }
> {
  const gitMeta = await resolveGitMetadata({
    adapter: params.adapter,
    cwd: params.cwd,
    env: params.env,
    ...(params.gitBin !== undefined ? { gitBin: params.gitBin } : {}),
  });
  const parsed = parseGhCliToProxyPlan(params.ghArgs, params.translator, {
    env: params.env,
    ...(gitMeta.remoteUrl !== null ? { boundRepo: gitMeta.remoteUrl } : {}),
  });
  if (!parsed.ok) return parsed;
  const resolved = await resolveProjectAndOperation(params, parsed.plan, gitMeta);
  if (!resolved.ok) return resolved;
  const rpc = await callParsedContractProcedure(
    buildFrontGateClientOptions(params),
    ["frontGate", "githubProxy"],
    { projectId: resolved.projectId, operation: resolved.operation },
    GithubProxyOutputSchema,
  );
  if (!rpc.ok) return rpc;
  return { ok: true, blocked: rpc.data.outcome === "blocked", output: rpc.data };
}

export function formatGhHelp(
  contractVersion: string,
  translator: CliTranslator = defaultCliTranslator,
): string {
  return formatBuiltinCommandHelp(
    "gh [--project <id>] -- <gh-subcommand> [args...]",
    CLI_DETAIL_I18N_KEYS.COMMAND_GH_SUMMARY,
    [
      `  --project <id>     ${translator(CLI_DETAIL_I18N_KEYS.OPTION_PUSH_PROJECT)}`,
      `  --url <url>        ${translator(CLI_DETAIL_I18N_KEYS.OPTION_URL)}`,
      `  --orca-home <dir>  ${translator(CLI_DETAIL_I18N_KEYS.OPTION_ORCA_HOME)}`,
    ],
    contractVersion,
    translator,
  );
}
