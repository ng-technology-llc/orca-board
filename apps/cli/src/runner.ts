import { CONTRACT_VERSION, computeContractVersion, contract, segment5Contract, type AnyContractRouter, type BearerToken } from "@orca-board/contract";
import { parseGeneratedCommandArgs } from "./arg-input.ts";
import { routeCliArgv, type GlobalCliFlags } from "./arg-router.ts";
import {
  handleDeviceCommand,
  handleOpenCommand,
  handlePairCommand,
  handleServeCommand,
  handleServiceCommand,
  handleTailscaleCommand,
  type BuiltinHandlerContext,
} from "./builtin-handlers.ts";
import { callContractProcedure, resolveSegment5Router, type CliFetchFn } from "./client.ts";
import { resolveCliConfig, type ResolvedCliConfig } from "./config.ts";
import { resolveCliCredential } from "./credentials.ts";
import { CLI_EXIT_CODES, type CliExitCode } from "./exit-codes.ts";
import { defaultFileExists, defaultReadFileOutcome, defaultRealPathOutcome, defaultStatFileOutcome, resolveSystemHomeDir, type ReadFileOutcome, type RealPathOutcome, type StatFileOutcome } from "./fs-defaults.ts";
import { DEFAULT_CLI_ALIASES, formatCommandHelp, formatRootHelp, generateCliCommands, type GeneratedCommandSpec } from "./generator.ts";
import { buildCliFailure, createI18nCliTranslator, resolveCliLocale, type CliFailure, type CliTranslator } from "./messages.ts";
import { createDefaultBrowserOpener, type BrowserOpener } from "./open-command.ts";
import { createDefaultPairingScreenSession, type PairingScreenSession } from "./qr.ts";
import { checkRunTerminalGuard, executeRunCommand, formatRunHelp, parseRunCommandArgs } from "./run-command.ts";
import { createDefaultServerLauncher, type ServerLauncher } from "./serve-command.ts";
import { createDefaultServicePlatformAdapter, type ServicePlatformAdapter } from "./service-platform.ts";
import { createDefaultTailscaleRunner, type TailscaleCommandRunner } from "./tailscale.ts";

export interface CliRuntimeDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
  readonly realHomeDir: string;
  readonly router: AnyContractRouter;
  readonly aliases: Readonly<Record<string, readonly (readonly string[])[]>>;
  readonly writeStdout: (text: string) => void;
  readonly writeStderr: (text: string) => void;
  readonly readFileOutcome: (filePath: string) => Promise<ReadFileOutcome>;
  readonly resolveRealPathOutcome: (filePath: string) => Promise<RealPathOutcome>;
  readonly statFileOutcome: (filePath: string) => Promise<StatFileOutcome>;
  readonly fileExists: (filePath: string) => Promise<boolean>;
  readonly fetchImpl?: CliFetchFn;
  readonly openBrowser: BrowserOpener;
  readonly launchServer: ServerLauncher;
  readonly serviceAdapter: ServicePlatformAdapter;
  readonly runTailscaleCommand: TailscaleCommandRunner;
  readonly pairingScreen: PairingScreenSession;
  readonly translator: CliTranslator;
  readonly cwd?: string;
}

export function createDefaultCliDeps(overrides?: Partial<CliRuntimeDeps>): CliRuntimeDeps {
  const env = overrides?.env ?? process.env;
  const realHome = overrides?.realHomeDir ?? overrides?.homeDir ?? resolveSystemHomeDir();
  return {
    env,
    homeDir: overrides?.homeDir ?? env["HOME"] ?? realHome,
    realHomeDir: realHome,
    router: overrides?.router ?? contract,
    aliases: overrides?.aliases ?? DEFAULT_CLI_ALIASES,
    writeStdout: overrides?.writeStdout ?? ((t: string) => { process.stdout.write(t); }),
    writeStderr: overrides?.writeStderr ?? ((t: string) => { process.stderr.write(t); }),
    readFileOutcome: overrides?.readFileOutcome ?? defaultReadFileOutcome,
    resolveRealPathOutcome: overrides?.resolveRealPathOutcome ?? defaultRealPathOutcome,
    statFileOutcome: overrides?.statFileOutcome ?? defaultStatFileOutcome,
    fileExists: overrides?.fileExists ?? defaultFileExists,
    ...(overrides?.fetchImpl !== undefined ? { fetchImpl: overrides.fetchImpl } : {}),
    openBrowser: overrides?.openBrowser ?? createDefaultBrowserOpener(),
    launchServer: overrides?.launchServer ?? createDefaultServerLauncher(),
    serviceAdapter:
      overrides?.serviceAdapter ??
      createDefaultServicePlatformAdapter({
        fileExists: overrides?.fileExists ?? defaultFileExists,
        ...(overrides?.fetchImpl !== undefined ? { fetchImpl: overrides.fetchImpl } : {}),
      }),
    runTailscaleCommand:
      overrides?.runTailscaleCommand ?? createDefaultTailscaleRunner(),
    pairingScreen:
      overrides?.pairingScreen ?? createDefaultPairingScreenSession(),
    translator: overrides?.translator ?? createI18nCliTranslator(resolveCliLocale(env)),
    ...(overrides?.cwd !== undefined ? { cwd: overrides.cwd } : {}),
  };
}

function emitJson(write: (text: string) => void, value: unknown): void {
  write(`${JSON.stringify(value, null, 2)}\n`);
}

function emitFailure(deps: CliRuntimeDeps, failure: CliFailure): CliExitCode {
  emitJson(deps.writeStderr, failure.envelope);
  return failure.exitCode;
}

async function resolveAuthenticatedContext(
  deps: CliRuntimeDeps,
  urlOverride: string | undefined,
  orcaHomeOverride: string | undefined,
): Promise<{ readonly ok: true; readonly config: ResolvedCliConfig; readonly token: BearerToken } | { readonly ok: false; readonly failure: CliFailure }> {
  const resolved = await resolveCliConfig({
    ...deps,
    ...(orcaHomeOverride !== undefined ? { orcaHomeOverride } : {}),
    ...(urlOverride !== undefined ? { urlOverride } : {}),
  });
  if (!resolved.ok) return resolved;
  const cred = await resolveCliCredential({
    ...deps,
    ownerTokenPath: resolved.config.paths.ownerTokenPath,
    ...(orcaHomeOverride !== undefined ? { orcaHomeOverride } : {}),
  });
  return cred.ok ? { ok: true, config: resolved.config, token: cred.token } : cred;
}

async function runAuthenticatedAction(
  deps: CliRuntimeDeps,
  globals: GlobalCliFlags,
  overrides: { readonly urlOverride?: string; readonly orcaHomeOverride?: string },
  contractVersion: string,
  action: (
    clientOptions: {
      readonly router: AnyContractRouter;
      readonly apiBaseUrl: string;
      readonly token: BearerToken;
      readonly contractVersion: string;
      readonly fetchImpl?: CliFetchFn;
      readonly translator: CliTranslator;
    },
    config: ResolvedCliConfig,
  ) => Promise<
    | { readonly ok: true; readonly data: unknown; readonly emitStdout?: boolean }
    | { readonly ok: false; readonly failure: CliFailure }
  >,
): Promise<CliExitCode> {
  const ctx = await resolveAuthenticatedContext(
    deps,
    overrides.urlOverride ?? globals.url,
    overrides.orcaHomeOverride ?? globals.orcaHome,
  );
  if (!ctx.ok) return emitFailure(deps, ctx.failure);
  const result = await action(
    {
      router: deps.router,
      apiBaseUrl: ctx.config.apiBaseUrl,
      token: ctx.token,
      contractVersion,
      ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
      translator: deps.translator,
    },
    ctx.config,
  );
  if (!result.ok) return emitFailure(deps, result.failure);
  if (result.emitStdout !== false) {
    emitJson(deps.writeStdout, result.data);
  }
  return CLI_EXIT_CODES.OK;
}

function buildBuiltinContext(deps: CliRuntimeDeps): BuiltinHandlerContext {
  return {
    env: deps.env,
    homeDir: deps.homeDir,
    realHomeDir: deps.realHomeDir,
    writeStdout: deps.writeStdout,
    fileExists: deps.fileExists,
    openBrowser: deps.openBrowser,
    launchServer: deps.launchServer,
    serviceAdapter: deps.serviceAdapter,
    runTailscaleCommand: deps.runTailscaleCommand,
    pairingScreen: deps.pairingScreen,
    translator: deps.translator,
    emitJsonStdout: (value: unknown) => {
      emitJson(deps.writeStdout, value);
    },
    emitFailure: (failure: CliFailure) => emitFailure(deps, failure),
    resolveConfig: (overrides) => resolveCliConfig({ ...deps, ...overrides }),
    runAuthenticated: (globals, overrides, contractVersion, action) =>
      runAuthenticatedAction(deps, globals, overrides, contractVersion, action),
  };
}

async function handleRunBuiltin(
  args: readonly string[],
  globals: GlobalCliFlags,
  contractVersion: string,
  deps: CliRuntimeDeps,
  ctx: BuiltinHandlerContext,
): Promise<CliExitCode> {
  const parsed = parseRunCommandArgs(args, ctx.translator);
  if (!parsed.ok) return ctx.emitFailure(parsed.failure);
  if (parsed.help || globals.help) {
    ctx.writeStdout(formatRunHelp(contractVersion, ctx.translator));
    return CLI_EXIT_CODES.OK;
  }
  const blocked = checkRunTerminalGuard(ctx.env, ctx.translator);
  if (blocked !== null) return ctx.emitFailure(blocked);
  return ctx.runAuthenticated(globals, parsed, contractVersion, async (opts) => {
    const out = await executeRunCommand({
      ...opts,
      env: ctx.env,
      defaultCwd: deps.cwd ?? process.cwd(),
      provider: parsed.provider,
      providerArgs: parsed.providerArgs,
      isWorkerRole: parsed.isWorkerRole,
      ...(parsed.machine !== undefined ? { machine: parsed.machine } : {}),
      ...(parsed.cwd !== undefined ? { cwd: parsed.cwd } : {}),
      ...(parsed.name !== undefined ? { name: parsed.name } : {}),
      ...(parsed.hookBackendUrl !== undefined ? { hookBackendUrl: parsed.hookBackendUrl } : {}),
    });
    return out.ok ? { ok: true, data: out.output } : out;
  });
}

function dispatchBuiltinCommand(
  name: "open" | "serve" | "service" | "pair" | "device" | "tailscale" | "run",
  args: readonly string[],
  globals: GlobalCliFlags,
  contractVersion: string,
  deps: CliRuntimeDeps,
): Promise<CliExitCode> {
  const ctx = buildBuiltinContext(deps);
  switch (name) {
    case "open": return handleOpenCommand(args, globals, contractVersion, ctx);
    case "serve": return handleServeCommand(args, globals, contractVersion, ctx);
    case "service": return handleServiceCommand(args, globals, contractVersion, ctx);
    case "pair": return handlePairCommand(args, globals, contractVersion, ctx);
    case "device": return handleDeviceCommand(args, globals, contractVersion, ctx);
    case "tailscale": return handleTailscaleCommand(args, globals, contractVersion, ctx);
    case "run": return handleRunBuiltin(args, globals, contractVersion, deps, ctx);
  }
}

async function handleGeneratedCommand(
  command: GeneratedCommandSpec,
  args: readonly string[],
  globals: GlobalCliFlags,
  contractVersion: string,
  deps: CliRuntimeDeps,
): Promise<CliExitCode> {
  const parsed = parseGeneratedCommandArgs(command, args, deps.translator);
  if (!parsed.ok) return emitFailure(deps, parsed.failure);
  if (parsed.help || globals.help) {
    deps.writeStdout(formatCommandHelp(command, contractVersion, deps.translator));
    return CLI_EXIT_CODES.OK;
  }
  return runAuthenticatedAction(deps, globals, parsed, contractVersion, (opts) => {
    const targetRouter =
      command.pathSegments[0] === "questions"
        ? resolveSegment5Router(opts.router, "questions")
        : opts.router;
    return callContractProcedure({ ...opts, router: targetRouter }, command.pathSegments, parsed.input);
  });
}

async function dispatchCli(argv: readonly string[], deps: CliRuntimeDeps): Promise<CliExitCode> {
  const ver = deps.router === contract ? CONTRACT_VERSION : computeContractVersion(deps.router);
  const effectiveRouter: AnyContractRouter =
    deps.router === contract ? { ...contract, questions: segment5Contract.questions } : deps.router;
  const effectiveAliases: Readonly<Record<string, readonly (readonly string[])[]>> =
    deps.router === contract ? { "questions.register": [["ask"]], ...deps.aliases } : deps.aliases;
  const commands = generateCliCommands(effectiveRouter, { aliases: effectiveAliases });
  const routed = routeCliArgv(argv, commands, deps.translator);
  if (!routed.ok) return emitFailure(deps, routed.failure);
  switch (routed.match.kind) {
    case "root_help":
      deps.writeStdout(formatRootHelp(commands, ver, deps.translator));
      return CLI_EXIT_CODES.OK;
    case "version":
      emitJson(deps.writeStdout, { contractVersion: ver });
      return CLI_EXIT_CODES.OK;
    case "builtin":
      return dispatchBuiltinCommand(
        routed.match.name,
        routed.match.args,
        routed.match.globals,
        ver,
        deps,
      );
    case "generated":
      return handleGeneratedCommand(routed.match.command, routed.match.args, routed.match.globals, ver, deps);
  }
}

export async function runOrcaCli(
  argv: readonly string[],
  deps: CliRuntimeDeps = createDefaultCliDeps(),
): Promise<CliExitCode> {
  try {
    return await dispatchCli(argv, deps);
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    return emitFailure(
      deps,
      buildCliFailure({
        code: "INTERNAL_ERROR",
        params: { reason },
        retryable: false,
        aiHint: "report_internal_error",
        translator: deps.translator,
      }),
    );
  }
}
