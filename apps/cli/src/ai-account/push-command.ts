import {
  GitBranchNameSchema,
  ProjectIdSchema,
  PushCodeOutputSchema,
  deriveRemoteProjectId,
  segment6Contract,
  type BearerToken,
  type PushCodeInput,
  type PushCodeOutput,
} from "@orca-board/contract";
import { invalidOptionFailure } from "../arg-router.ts";
import { callParsedContractProcedure, type CliFetchFn, type OrcaClientOptions } from "../client.ts";
import type { CliFailure, CliTranslator } from "../messages.ts";
import type { ServicePlatformAdapter } from "../service-platform.ts";
import {
  formatPushHelp,
  parsePushCommandArgs,
  type ParsedPushOptions,
  type PushCommandArgsResult,
} from "./push-args.ts";

export {
  formatPushHelp,
  parsePushCommandArgs,
  type ParsedPushOptions,
  type PushCommandArgsResult,
};

function nonEmptyStdout(exitCode: number | null, stdout: string): string | null {
  if (exitCode !== 0) return null;
  const trimmed = stdout.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function resolveGitMetadata(params: {
  readonly adapter: ServicePlatformAdapter;
  readonly cwd: string;
  readonly gitBin?: string;
}): Promise<{
  readonly repoPath: string | null;
  readonly branch: string | null;
  readonly remoteUrl: string | null;
}> {
  const gitBin = params.gitBin ?? "/usr/bin/git";
  const topRes = await params.adapter.runCommand(gitBin, ["-C", params.cwd, "rev-parse", "--show-toplevel"], 5_000);
  const repoPath = nonEmptyStdout(topRes.exitCode, topRes.stdout);
  const effectiveDir = repoPath ?? params.cwd;
  const branchRes = await params.adapter.runCommand(gitBin, ["-C", effectiveDir, "rev-parse", "--abbrev-ref", "HEAD"], 5_000);
  const branch = nonEmptyStdout(branchRes.exitCode, branchRes.stdout);
  const remoteRes = await params.adapter.runCommand(gitBin, ["-C", effectiveDir, "remote", "get-url", "origin"], 5_000);
  const remoteUrl = nonEmptyStdout(remoteRes.exitCode, remoteRes.stdout);
  return { repoPath, branch, remoteUrl };
}

export interface ExecutePushCommandOptions {
  readonly options: ParsedPushOptions;
  readonly apiBaseUrl: string;
  readonly token: BearerToken;
  readonly contractVersion: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly adapter: ServicePlatformAdapter;
  readonly fetchImpl?: CliFetchFn;
  readonly translator?: CliTranslator;
  readonly gitBin?: string;
}

export function buildFrontGateClientOptions(params: {
  readonly apiBaseUrl: string;
  readonly token: BearerToken;
  readonly contractVersion: string;
  readonly fetchImpl?: CliFetchFn;
  readonly translator?: CliTranslator;
}): OrcaClientOptions {
  return {
    router: segment6Contract,
    apiBaseUrl: params.apiBaseUrl,
    token: params.token,
    contractVersion: params.contractVersion,
    ...(params.fetchImpl !== undefined ? { fetchImpl: params.fetchImpl } : {}),
    ...(params.translator !== undefined ? { translator: params.translator } : {}),
  };
}

export async function executePushCommand(
  params: ExecutePushCommandOptions,
): Promise<
  | { readonly ok: true; readonly blocked: boolean; readonly output: PushCodeOutput }
  | { readonly ok: false; readonly failure: CliFailure }
> {
  const opts = params.options;
  const effectiveCwd = opts.repoPath ?? params.cwd;
  const gitMeta = await resolveGitMetadata({
    adapter: params.adapter,
    cwd: effectiveCwd,
    ...(params.gitBin !== undefined ? { gitBin: params.gitBin } : {}),
  });
  const repoPath = opts.repoPath ?? gitMeta.repoPath ?? effectiveCwd;
  const branchRaw = opts.branch ?? gitMeta.branch;
  const parsedBranch = GitBranchNameSchema.safeParse(branchRaw ?? "");
  if (!parsedBranch.success) {
    return { ok: false, failure: invalidOptionFailure("branch", "cannot_resolve_branch", params.translator) };
  }
  const envProject = params.env["ORCA_PROJECT_ID"]?.trim();
  const derivedProject = gitMeta.remoteUrl !== null ? deriveRemoteProjectId(gitMeta.remoteUrl) : null;
  const projectCandidate = opts.projectId ?? envProject ?? derivedProject ?? "";
  const parsedProject = ProjectIdSchema.safeParse(projectCandidate);
  if (!parsedProject.success) {
    return { ok: false, failure: invalidOptionFailure("project", "cannot_resolve_project_id", params.translator) };
  }
  const input: PushCodeInput = {
    projectId: parsedProject.data,
    branch: parsedBranch.data,
    ...(opts.forceWithLease ? { forceWithLease: true } : {}),
    source: {
      kind: "machine_repo",
      repoPath,
      ...(opts.machineCode !== undefined ? { machineCode: opts.machineCode } : {}),
      ...(opts.baseRef !== undefined ? { baseRef: opts.baseRef } : {}),
    },
  };
  const rpc = await callParsedContractProcedure(
    buildFrontGateClientOptions(params),
    ["frontGate", "pushCode"],
    input,
    PushCodeOutputSchema,
  );
  if (!rpc.ok) return rpc;
  return { ok: true, blocked: rpc.data.outcome === "blocked", output: rpc.data };
}
