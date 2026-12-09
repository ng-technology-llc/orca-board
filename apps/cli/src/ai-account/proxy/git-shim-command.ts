import {
  resolveGitCommand,
  sanitizeGitEnv,
  type GitAliasLookupFn,
} from "@orca-board/outbound-args";
import { invalidOptionFailure, type GlobalCliFlags } from "../../api-definition/arg-router.ts";
import type { BuiltinHandlerContext } from "../../builtin-handlers.ts";
import { CLI_EXIT_CODES, type CliExitCode } from "../../shared/exit-codes.ts";
import type { CliFailure, CliTranslator } from "../../shared/messages.ts";
import type { ServicePlatformAdapter } from "../../system-service/service-platform.ts";
import {
  disallowedPushFailure,
  validateAiPushDecisionToOptions,
  type ParsedPushOptions,
} from "./push-args.ts";
import { executePushCommand } from "./push-command.ts";

type ParsedGitShimArgsResult =
  | { readonly ok: true; readonly realGit: string; readonly gitArgs: readonly string[] }
  | { readonly ok: false; readonly failure: CliFailure };

function parseGitShimArgs(
  args: readonly string[],
  translator?: CliTranslator,
): ParsedGitShimArgsResult {
  let realGit = "/usr/bin/git";
  let idx = 0;
  while (idx < args.length) {
    const tok = args[idx] ?? "";
    if (tok === "--") {
      idx += 1;
      break;
    }
    if (tok === "--real-git") {
      const val = args[idx + 1];
      if (val === undefined || val.length === 0) {
        return { ok: false, failure: invalidOptionFailure("real-git", "missing_value", translator) };
      }
      realGit = val;
      idx += 2;
      continue;
    }
    break;
  }
  return { ok: true, realGit, gitArgs: args.slice(idx) };
}

function createAliasLookup(params: {
  readonly realGit: string;
  readonly cwd: string;
  readonly sanitizedEnv: Readonly<Record<string, string>>;
  readonly adapter: ServicePlatformAdapter;
}): GitAliasLookupFn {
  return async ({ lookupArgs }) => {
    const res = await params.adapter.runCommand(params.realGit, lookupArgs, 5_000, {
      cwd: params.cwd,
      env: params.sanitizedEnv,
    });
    if (res.spawnErrorCode !== null || res.timedOut) {
      const trimmedErr = res.stderr.trim();
      const message =
        trimmedErr.length > 0 ? trimmedErr : (res.spawnErrorCode ?? "timeout");
      return { kind: "error", message };
    }
    if (res.exitCode === 0) return { kind: "found", value: res.stdout.trimEnd() };
    const trimmedErr = res.stderr.trim();
    if (res.exitCode === 1 && trimmedErr.length === 0) return { kind: "not_found" };
    return {
      kind: "error",
      message: trimmedErr.length > 0 ? trimmedErr : `exit_${String(res.exitCode)}`,
    };
  };
}

export async function runAuthenticatedPushOptions(params: {
  readonly options: ParsedPushOptions;
  readonly realGit?: string;
  readonly globals: GlobalCliFlags;
  readonly contractVersion: string;
  readonly ctx: BuiltinHandlerContext;
  readonly cwd: string;
  readonly writeStderr: (text: string) => void;
}): Promise<CliExitCode> {
  const state = { blocked: false };
  const code = await params.ctx.runAuthenticated(
    params.globals,
    params.options,
    params.contractVersion,
    async (opts) => {
      const out = await executePushCommand({
        options: params.options,
        apiBaseUrl: opts.apiBaseUrl,
        token: opts.token,
        contractVersion: opts.contractVersion,
        env: params.ctx.env,
        cwd: params.cwd,
        adapter: params.ctx.serviceAdapter,
        ...(params.realGit !== undefined ? { gitBin: params.realGit } : {}),
        ...(opts.fetchImpl !== undefined ? { fetchImpl: opts.fetchImpl } : {}),
        translator: params.ctx.translator,
      });
      if (!out.ok) return out;
      if (out.blocked) {
        state.blocked = true;
        params.writeStderr(`${JSON.stringify(out.output, null, 2)}\n`);
        return { ok: true, data: out.output, emitStdout: false };
      }
      return { ok: true, data: out.output };
    },
  );
  return code === CLI_EXIT_CODES.OK && state.blocked ? CLI_EXIT_CODES.ERROR : code;
}

export async function handleGitShimBuiltin(params: {
  readonly args: readonly string[];
  readonly globals: GlobalCliFlags;
  readonly contractVersion: string;
  readonly ctx: BuiltinHandlerContext;
  readonly cwd: string;
  readonly writeStderr: (text: string) => void;
}): Promise<CliExitCode> {
  const parsed = parseGitShimArgs(params.args, params.ctx.translator);
  if (!parsed.ok) return params.ctx.emitFailure(parsed.failure);

  const sanitizedEnv = sanitizeGitEnv(params.ctx.env, "ai-account");
  const decision = await resolveGitCommand(parsed.gitArgs, {
    mode: "ai-account",
    env: params.ctx.env,
    lookupConfigAlias: createAliasLookup({
      realGit: parsed.realGit,
      cwd: params.cwd,
      sanitizedEnv,
      adapter: params.ctx.serviceAdapter,
    }),
  });

  if (decision.kind === "deny") {
    return params.ctx.emitFailure(
      disallowedPushFailure(`${decision.code}:${decision.detail}`, params.ctx.translator),
    );
  }
  if (decision.kind === "passthrough") {
    const res = await params.ctx.serviceAdapter.runCommand(parsed.realGit, parsed.gitArgs, 0, {
      cwd: params.cwd,
      env: sanitizedEnv,
      inheritStdio: true,
    });
    if (res.stdout.length > 0) params.ctx.writeStdout(res.stdout);
    if (res.stderr.length > 0) params.writeStderr(res.stderr);
    return res.exitCode === 0 ? CLI_EXIT_CODES.OK : CLI_EXIT_CODES.ERROR;
  }

  const pushOpts = validateAiPushDecisionToOptions(decision, params.ctx.translator);
  if (!pushOpts.ok) return params.ctx.emitFailure(pushOpts.failure);
  if (pushOpts.help) {
    const res = await params.ctx.serviceAdapter.runCommand(parsed.realGit, parsed.gitArgs, 5_000, {
      cwd: params.cwd,
      env: sanitizedEnv,
      inheritStdio: true,
    });
    return res.exitCode === 0 ? CLI_EXIT_CODES.OK : CLI_EXIT_CODES.ERROR;
  }
  return runAuthenticatedPushOptions({
    options: pushOpts.options,
    realGit: parsed.realGit,
    globals: params.globals,
    contractVersion: params.contractVersion,
    ctx: params.ctx,
    cwd: params.cwd,
    writeStderr: params.writeStderr,
  });
}
