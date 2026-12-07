import { CONTRACT_VERSION, computeContractVersion, contract, type AnyContractRouter, type BearerToken } from "@orca-board/contract";
import { parseGeneratedCommandArgs } from "./arg-input.ts";
import { routeCliArgv, type GlobalCliFlags } from "./arg-router.ts";
import { callContractProcedure, type CliFetchFn } from "./client.ts";
import { resolveCliConfig, type ResolvedCliConfig } from "./config.ts";
import { resolveCliCredential } from "./credentials.ts";
import { CLI_EXIT_CODES, type CliExitCode } from "./exit-codes.ts";
import { defaultFileExists, defaultReadFileOutcome, defaultRealPathOutcome, defaultStatFileOutcome, resolveSystemHomeDir, type ReadFileOutcome, type RealPathOutcome, type StatFileOutcome } from "./fs-defaults.ts";
import { DEFAULT_CLI_ALIASES, formatCommandHelp, formatRootHelp, generateCliCommands, type GeneratedCommandSpec } from "./generator.ts";
import { buildCliFailure, createI18nCliTranslator, resolveCliLocale, type CliFailure, type CliTranslator } from "./messages.ts";
import { checkOpenTerminalGuard, createDefaultBrowserOpener, executeOpenCommand, formatOpenHelp, parseOpenCommandArgs, type BrowserOpener } from "./open-command.ts";
import { checkServeTerminalGuard, createDefaultServerLauncher, executeServeCommand, formatServeHelp, parseServeCommandArgs, type ServerLauncher } from "./serve-command.ts";
import { checkServiceTerminalGuard, executeServiceCommand, formatServiceHelp, parseServiceCommandArgs } from "./service-command.ts";
import { createDefaultServicePlatformAdapter, type ServicePlatformAdapter } from "./service-platform.ts";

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
  readonly translator: CliTranslator;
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
    translator: overrides?.translator ?? createI18nCliTranslator(resolveCliLocale(env)),
  };
}

function emitJson(write: (text: string) => void, value: unknown): void {
  write(`${JSON.stringify(value, null, 2)}\n`);
}

function emitFailure(deps: CliRuntimeDeps, failure: CliFailure): CliExitCode {
  emitJson(deps.writeStderr, failure.envelope);
  return failure.exitCode;
}

function resolveConfigWithDeps(
  deps: CliRuntimeDeps,
  overrides: { readonly orcaHomeOverride?: string; readonly urlOverride?: string; readonly portOverride?: string },
) {
  return resolveCliConfig({ ...deps, ...overrides });
}

async function resolveAuthenticatedContext(
  deps: CliRuntimeDeps,
  urlOverride: string | undefined,
  orcaHomeOverride: string | undefined,
): Promise<{ readonly ok: true; readonly config: ResolvedCliConfig; readonly token: BearerToken } | { readonly ok: false; readonly failure: CliFailure }> {
  const resolved = await resolveConfigWithDeps(deps, {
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
  ) => Promise<{ readonly ok: true; readonly data: unknown } | { readonly ok: false; readonly failure: CliFailure }>,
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
  emitJson(deps.writeStdout, result.data);
  return CLI_EXIT_CODES.OK;
}

async function handleOpenCommand(
  args: readonly string[],
  globals: GlobalCliFlags,
  contractVersion: string,
  deps: CliRuntimeDeps,
): Promise<CliExitCode> {
  const parsed = parseOpenCommandArgs(args, deps.translator);
  if (!parsed.ok) return emitFailure(deps, parsed.failure);
  if (parsed.help || globals.help) {
    deps.writeStdout(formatOpenHelp(contractVersion, deps.translator));
    return CLI_EXIT_CODES.OK;
  }
  const blocked = checkOpenTerminalGuard(deps.env, deps.translator);
  if (blocked !== null) return emitFailure(deps, blocked);
  return runAuthenticatedAction(deps, globals, parsed, contractVersion, async (opts, cfg) => {
    const out = await executeOpenCommand({ ...opts, env: deps.env, baseUrl: cfg.baseUrl, openBrowser: deps.openBrowser });
    return out.ok ? { ok: true, data: out.output } : out;
  });
}

async function handleServeCommand(
  args: readonly string[],
  globals: GlobalCliFlags,
  contractVersion: string,
  deps: CliRuntimeDeps,
): Promise<CliExitCode> {
  const parsed = parseServeCommandArgs(args, deps.translator);
  if (!parsed.ok) return emitFailure(deps, parsed.failure);
  if (parsed.help || globals.help) {
    deps.writeStdout(formatServeHelp(contractVersion, deps.translator));
    return CLI_EXIT_CODES.OK;
  }
  const blocked = checkServeTerminalGuard(deps.env, deps.translator);
  if (blocked !== null) return emitFailure(deps, blocked);
  const orcaHomeOverride = parsed.orcaHomeOverride ?? globals.orcaHome;
  const resolved = await resolveConfigWithDeps(deps, {
    ...(orcaHomeOverride !== undefined ? { orcaHomeOverride } : {}),
    ...(parsed.portOverride !== undefined ? { portOverride: parsed.portOverride } : {}),
  });
  if (!resolved.ok) return emitFailure(deps, resolved.failure);
  const out = await executeServeCommand({
    env: deps.env,
    config: resolved.config,
    ...(orcaHomeOverride !== undefined ? { orcaHomeOverride } : {}),
    fileExists: deps.fileExists,
    launchServer: deps.launchServer,
    translator: deps.translator,
  });
  return out.ok ? out.exitCode : emitFailure(deps, out.failure);
}

async function handleServiceCommand(
  args: readonly string[],
  globals: GlobalCliFlags,
  contractVersion: string,
  deps: CliRuntimeDeps,
): Promise<CliExitCode> {
  const parsed = parseServiceCommandArgs(args, deps.translator);
  if (!parsed.ok) return emitFailure(deps, parsed.failure);
  if (parsed.help || globals.help) {
    deps.writeStdout(formatServiceHelp(contractVersion, deps.translator));
    return CLI_EXIT_CODES.OK;
  }
  const blocked = checkServiceTerminalGuard(deps.env, deps.translator);
  if (blocked !== null) return emitFailure(deps, blocked);
  const orcaHomeOverride = parsed.orcaHomeOverride ?? globals.orcaHome;
  const resolved = await resolveConfigWithDeps(deps, {
    ...(orcaHomeOverride !== undefined ? { orcaHomeOverride } : {}),
    ...(parsed.portOverride !== undefined ? { portOverride: parsed.portOverride } : {}),
  });
  if (!resolved.ok) return emitFailure(deps, resolved.failure);
  const out = await executeServiceCommand({
    action: parsed.action,
    env: deps.env,
    homeDir: deps.homeDir,
    config: resolved.config,
    ...(parsed.nameOverride !== undefined ? { nameOverride: parsed.nameOverride } : {}),
    ...(orcaHomeOverride !== undefined ? { orcaHomeOverride } : {}),
    ...(parsed.portOverride !== undefined ? { portOverride: parsed.portOverride } : {}),
    timeoutMs: parsed.timeoutMs,
    adapter: deps.serviceAdapter,
    translator: deps.translator,
  });
  if (!out.ok) return emitFailure(deps, out.failure);
  emitJson(deps.writeStdout, out.data);
  return CLI_EXIT_CODES.OK;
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
  return runAuthenticatedAction(deps, globals, parsed, contractVersion, (opts) =>
    callContractProcedure(opts, command.pathSegments, parsed.input),
  );
}

async function dispatchCli(argv: readonly string[], deps: CliRuntimeDeps): Promise<CliExitCode> {
  const ver = deps.router === contract ? CONTRACT_VERSION : computeContractVersion(deps.router);
  const commands = generateCliCommands(deps.router, { aliases: deps.aliases });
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
      if (routed.match.name === "open") return handleOpenCommand(routed.match.args, routed.match.globals, ver, deps);
      if (routed.match.name === "serve") return handleServeCommand(routed.match.args, routed.match.globals, ver, deps);
      return handleServiceCommand(routed.match.args, routed.match.globals, ver, deps);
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
