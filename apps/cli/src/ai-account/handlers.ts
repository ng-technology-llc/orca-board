import { invalidOptionFailure, type GlobalCliFlags } from "../arg-router.ts";
import type { BuiltinHandlerContext } from "../builtin-handlers.ts";
import { CLI_EXIT_CODES, type CliExitCode } from "../exit-codes.ts";
import type { ReadFileOutcome } from "../fs-defaults.ts";
import {
  executeGhCommand,
  formatGhHelp,
  parseGhCommandArgs,
} from "./gh-proxy-command.ts";
import { handleGitShimBuiltin, runAuthenticatedPushOptions } from "./git-shim-command.ts";
import {
  formatPushHelp,
  parsePushCommandArgs,
} from "./push-command.ts";
import {
  checkSetupTerminalGuard,
  executeSetupCommand,
  formatSetupHelp,
  parseSetupCommandArgs,
} from "./setup-command.ts";

export interface AiAccountBuiltinExtras {
  readonly cwd: string;
  readonly writeStderr: (text: string) => void;
  readonly readFileOutcome: (filePath: string) => Promise<ReadFileOutcome>;
  readonly readStdin?: () => Promise<string>;
}

function resolveSetupOverrides(
  subHome: string | undefined,
  globalHome: string | undefined,
  subUrl: string | undefined,
  globalUrl: string | undefined,
  translator: BuiltinHandlerContext["translator"],
):
  | { readonly ok: true; readonly orcaHomeOverride?: string; readonly urlOverride?: string }
  | { readonly ok: false; readonly failure: ReturnType<typeof invalidOptionFailure> } {
  if (subHome !== undefined && globalHome !== undefined && subHome !== globalHome) {
    return { ok: false, failure: invalidOptionFailure("orca-home", "conflicting_orca-home_options", translator) };
  }
  if (subUrl !== undefined && globalUrl !== undefined && subUrl !== globalUrl) {
    return { ok: false, failure: invalidOptionFailure("url", "conflicting_url_options", translator) };
  }
  const orcaHomeOverride = subHome ?? globalHome;
  const urlOverride = subUrl ?? globalUrl;
  return {
    ok: true,
    ...(orcaHomeOverride !== undefined ? { orcaHomeOverride } : {}),
    ...(urlOverride !== undefined ? { urlOverride } : {}),
  };
}

async function handleSetupBuiltin(
  args: readonly string[],
  globals: GlobalCliFlags,
  contractVersion: string,
  ctx: BuiltinHandlerContext,
): Promise<CliExitCode> {
  const parsed = parseSetupCommandArgs(args, ctx.translator);
  if (!parsed.ok) return ctx.emitFailure(parsed.failure);
  if (parsed.help || globals.help) {
    ctx.writeStdout(formatSetupHelp(contractVersion, ctx.translator));
    return CLI_EXIT_CODES.OK;
  }
  const blocked = checkSetupTerminalGuard(ctx.env, ctx.translator);
  if (blocked !== null) return ctx.emitFailure(blocked);

  if (parsed.options.check) {
    return ctx.runAuthenticated(globals, parsed.options, contractVersion, async (opts, cfg) => {
      const out = await executeSetupCommand({
        options: parsed.options,
        env: ctx.env,
        config: cfg,
        adapter: ctx.serviceAdapter,
        token: opts.token,
        contractVersion: opts.contractVersion,
        ...(opts.fetchImpl !== undefined ? { fetchImpl: opts.fetchImpl } : {}),
        translator: ctx.translator,
      });
      return out.ok ? { ok: true, data: out.output } : out;
    });
  }

  const overrides = resolveSetupOverrides(
    parsed.options.orcaHomeOverride,
    globals.orcaHome,
    parsed.options.urlOverride,
    globals.url,
    ctx.translator,
  );
  if (!overrides.ok) return ctx.emitFailure(overrides.failure);
  const resolved = await ctx.resolveConfig({
    ...(overrides.orcaHomeOverride !== undefined ? { orcaHomeOverride: overrides.orcaHomeOverride } : {}),
    ...(overrides.urlOverride !== undefined ? { urlOverride: overrides.urlOverride } : {}),
  });
  if (!resolved.ok) return ctx.emitFailure(resolved.failure);
  const out = await executeSetupCommand({
    options: parsed.options,
    env: ctx.env,
    config: resolved.config,
    adapter: ctx.serviceAdapter,
    translator: ctx.translator,
  });
  if (!out.ok) return ctx.emitFailure(out.failure);
  ctx.emitJsonStdout(out.output);
  return CLI_EXIT_CODES.OK;
}

async function handlePushBuiltin(
  args: readonly string[],
  globals: GlobalCliFlags,
  contractVersion: string,
  ctx: BuiltinHandlerContext,
  extras: AiAccountBuiltinExtras,
): Promise<CliExitCode> {
  const parsed = parsePushCommandArgs(args, ctx.translator, ctx.env);
  if (!parsed.ok) return ctx.emitFailure(parsed.failure);
  if (parsed.help || globals.help) {
    ctx.writeStdout(formatPushHelp(contractVersion, ctx.translator));
    return CLI_EXIT_CODES.OK;
  }
  return runAuthenticatedPushOptions({
    options: parsed.options,
    globals,
    contractVersion,
    ctx,
    cwd: extras.cwd,
    writeStderr: extras.writeStderr,
  });
}

async function handleGhBuiltin(
  args: readonly string[],
  globals: GlobalCliFlags,
  contractVersion: string,
  ctx: BuiltinHandlerContext,
  extras: AiAccountBuiltinExtras,
): Promise<CliExitCode> {
  const parsed = parseGhCommandArgs(args, ctx.translator);
  if (!parsed.ok) return ctx.emitFailure(parsed.failure);
  if (parsed.help || globals.help) {
    ctx.writeStdout(formatGhHelp(contractVersion, ctx.translator));
    return CLI_EXIT_CODES.OK;
  }
  const state = { blocked: false };
  const code = await ctx.runAuthenticated(globals, parsed, contractVersion, async (opts) => {
    const out = await executeGhCommand({
      ghArgs: parsed.ghArgs,
      ...(parsed.projectId !== undefined ? { projectId: parsed.projectId } : {}),
      apiBaseUrl: opts.apiBaseUrl,
      token: opts.token,
      contractVersion: opts.contractVersion,
      env: ctx.env,
      cwd: extras.cwd,
      adapter: ctx.serviceAdapter,
      readFileOutcome: extras.readFileOutcome,
      ...(extras.readStdin !== undefined ? { readStdin: extras.readStdin } : {}),
      ...(opts.fetchImpl !== undefined ? { fetchImpl: opts.fetchImpl } : {}),
      translator: ctx.translator,
    });
    if (!out.ok) return out;
    if (out.output.outcome === "blocked") {
      state.blocked = true;
      extras.writeStderr(`${JSON.stringify(out.output, null, 2)}\n`);
      return { ok: true, data: out.output, emitStdout: false };
    }
    if (out.output.action === "pr_diff" && typeof out.output.data === "string") {
      ctx.writeStdout(out.output.data);
      return { ok: true, data: out.output.data, emitStdout: false };
    }
    return { ok: true, data: out.output.data };
  });
  return code === CLI_EXIT_CODES.OK && state.blocked ? CLI_EXIT_CODES.ERROR : code;
}

export function dispatchAiAccountBuiltin(
  name: "setup" | "push" | "gh" | "git",
  args: readonly string[],
  globals: GlobalCliFlags,
  contractVersion: string,
  ctx: BuiltinHandlerContext,
  extras: AiAccountBuiltinExtras,
): Promise<CliExitCode> {
  if (name === "setup") return handleSetupBuiltin(args, globals, contractVersion, ctx);
  if (name === "push") return handlePushBuiltin(args, globals, contractVersion, ctx, extras);
  if (name === "git") {
    return handleGitShimBuiltin({
      args,
      globals,
      contractVersion,
      ctx,
      cwd: extras.cwd,
      writeStderr: extras.writeStderr,
    });
  }
  return handleGhBuiltin(args, globals, contractVersion, ctx, extras);
}
