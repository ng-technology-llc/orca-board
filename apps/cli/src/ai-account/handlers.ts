import type { GlobalCliFlags } from "../arg-router.ts";
import type { BuiltinHandlerContext } from "../builtin-handlers.ts";
import { CLI_EXIT_CODES, type CliExitCode } from "../exit-codes.ts";
import type { ReadFileOutcome } from "../fs-defaults.ts";
import {
  executeGhCommand,
  formatGhHelp,
  parseGhCommandArgs,
} from "./gh-proxy-command.ts";
import {
  executePushCommand,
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

  const orcaHomeOverride = parsed.options.orcaHomeOverride ?? globals.orcaHome;
  const urlOverride = parsed.options.urlOverride ?? globals.url;
  const resolved = await ctx.resolveConfig({
    ...(orcaHomeOverride !== undefined ? { orcaHomeOverride } : {}),
    ...(urlOverride !== undefined ? { urlOverride } : {}),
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
  const parsed = parsePushCommandArgs(args, ctx.translator);
  if (!parsed.ok) return ctx.emitFailure(parsed.failure);
  if (parsed.help || globals.help) {
    ctx.writeStdout(formatPushHelp(contractVersion, ctx.translator));
    return CLI_EXIT_CODES.OK;
  }
  const state = { blocked: false };
  const code = await ctx.runAuthenticated(globals, parsed.options, contractVersion, async (opts) => {
    const out = await executePushCommand({
      options: parsed.options,
      apiBaseUrl: opts.apiBaseUrl,
      token: opts.token,
      contractVersion: opts.contractVersion,
      env: ctx.env,
      cwd: extras.cwd,
      adapter: ctx.serviceAdapter,
      ...(opts.fetchImpl !== undefined ? { fetchImpl: opts.fetchImpl } : {}),
      translator: ctx.translator,
    });
    if (!out.ok) return out;
    if (out.blocked) {
      state.blocked = true;
      extras.writeStderr(`${JSON.stringify(out.output, null, 2)}\n`);
      return { ok: true, data: out.output, emitStdout: false };
    }
    return { ok: true, data: out.output };
  });
  return code === CLI_EXIT_CODES.OK && state.blocked ? CLI_EXIT_CODES.ERROR : code;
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
  name: "setup" | "push" | "gh",
  args: readonly string[],
  globals: GlobalCliFlags,
  contractVersion: string,
  ctx: BuiltinHandlerContext,
  extras: AiAccountBuiltinExtras,
): Promise<CliExitCode> {
  if (name === "setup") return handleSetupBuiltin(args, globals, contractVersion, ctx);
  if (name === "push") return handlePushBuiltin(args, globals, contractVersion, ctx, extras);
  return handleGhBuiltin(args, globals, contractVersion, ctx, extras);
}
