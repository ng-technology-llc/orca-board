import { resolve } from "node:path";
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
import {
  sanitizeGitEnv,
  verifyAiPushSourceRefMatchesBranch,
} from "@orca-board/outbound-args";
import { invalidOptionFailure } from "../arg-router.ts";
import { callParsedContractProcedure, type CliFetchFn, type OrcaClientOptions } from "../client.ts";
import type { CliFailure, CliTranslator } from "../messages.ts";
import type { ServicePlatformAdapter } from "../service-platform.ts";
import {
  disallowedPushFailure,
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
  readonly remote?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly gitBin?: string;
}): Promise<{
  readonly repoPath: string | null;
  readonly branch: string | null;
  readonly remoteUrl: string | null;
}> {
  const gitBin = params.gitBin ?? "/usr/bin/git";
  const remoteName = params.remote ?? "origin";
  const execOpts =
    params.env !== undefined ? { env: sanitizeGitEnv(params.env, "ai-account") } : undefined;
  const topRes = await params.adapter.runCommand(
    gitBin,
    ["-C", params.cwd, "rev-parse", "--show-toplevel"],
    5_000,
    execOpts,
  );
  const repoPath = nonEmptyStdout(topRes.exitCode, topRes.stdout);
  const effectiveDir = repoPath ?? params.cwd;
  const branchRes = await params.adapter.runCommand(
    gitBin,
    ["-C", effectiveDir, "rev-parse", "--abbrev-ref", "HEAD"],
    5_000,
    execOpts,
  );
  const branch = nonEmptyStdout(branchRes.exitCode, branchRes.stdout);
  const remoteRes = await params.adapter.runCommand(
    gitBin,
    ["-C", effectiveDir, "remote", "get-url", remoteName],
    5_000,
    execOpts,
  );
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

function buildValidatedPushInput(params: {
  readonly opts: ParsedPushOptions;
  readonly effectiveCwd: string;
  readonly gitMeta: { readonly repoPath: string | null; readonly branch: string | null; readonly remoteUrl: string | null };
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly translator?: CliTranslator;
}): { readonly ok: true; readonly input: PushCodeInput } | { readonly ok: false; readonly failure: CliFailure } {
  const { opts, effectiveCwd, gitMeta, env, translator } = params;
  const sourceCheck = verifyAiPushSourceRefMatchesBranch(
    {
      ...(opts.sourceRef !== undefined ? { sourceRef: opts.sourceRef } : {}),
      ...(opts.branch !== undefined ? { destinationBranch: opts.branch } : {}),
      hasExplicitSource: opts.hasExplicitSource === true,
    },
    gitMeta.branch,
  );
  if (!sourceCheck.ok) {
    return { ok: false, failure: disallowedPushFailure(`${sourceCheck.code}:${sourceCheck.detail}`, translator) };
  }
  const parsedBranch = GitBranchNameSchema.safeParse(opts.branch ?? gitMeta.branch ?? "");
  if (!parsedBranch.success) {
    return { ok: false, failure: invalidOptionFailure("branch", "cannot_resolve_branch", translator) };
  }
  const envProject = env["ORCA_PROJECT_ID"]?.trim();
  const derivedProject = gitMeta.remoteUrl !== null ? deriveRemoteProjectId(gitMeta.remoteUrl) : null;
  const parsedProject = ProjectIdSchema.safeParse(opts.projectId ?? envProject ?? derivedProject ?? "");
  if (!parsedProject.success) {
    return { ok: false, failure: invalidOptionFailure("project", "cannot_resolve_project_id", translator) };
  }
  return {
    ok: true,
    input: {
      projectId: parsedProject.data,
      branch: parsedBranch.data,
      ...(opts.forceWithLease ? { forceWithLease: true } : {}),
      source: {
        kind: "machine_repo",
        repoPath: gitMeta.repoPath ?? effectiveCwd,
        ...(opts.machineCode !== undefined ? { machineCode: opts.machineCode } : {}),
        ...(opts.baseRef !== undefined ? { baseRef: opts.baseRef } : {}),
      },
    },
  };
}

export async function executePushCommand(
  params: ExecutePushCommandOptions,
): Promise<
  | { readonly ok: true; readonly blocked: boolean; readonly output: PushCodeOutput }
  | { readonly ok: false; readonly failure: CliFailure }
> {
  const opts = params.options;
  const effectiveCwd = opts.repoPath !== undefined ? resolve(params.cwd, opts.repoPath) : params.cwd;
  const gitMeta = await resolveGitMetadata({
    adapter: params.adapter,
    cwd: effectiveCwd,
    ...(opts.remote !== undefined ? { remote: opts.remote } : {}),
    env: params.env,
    ...(params.gitBin !== undefined ? { gitBin: params.gitBin } : {}),
  });
  const built = buildValidatedPushInput({
    opts,
    effectiveCwd,
    gitMeta,
    env: params.env,
    ...(params.translator !== undefined ? { translator: params.translator } : {}),
  });
  if (!built.ok) return built;
  const rpc = await callParsedContractProcedure(
    buildFrontGateClientOptions(params),
    ["frontGate", "pushCode"],
    built.input,
    PushCodeOutputSchema,
  );
  if (!rpc.ok) return rpc;
  return { ok: true, blocked: rpc.data.outcome === "blocked", output: rpc.data };
}
