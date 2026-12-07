import { homedir } from "node:os";
import {
  CONTRACT_VERSION,
  computeContractVersion,
  contract,
  type AnyContractRouter,
  type BearerToken,
} from "@orca-board/contract";
import { parseGeneratedCommandArgs } from "./arg-input.ts";
import { routeCliArgv, type GlobalCliFlags } from "./arg-router.ts";
import { callContractProcedure, type CliFetchFn } from "./client.ts";
import { resolveCliConfig, type ResolvedCliConfig } from "./config.ts";
import { resolveCliCredential } from "./credentials.ts";
import { CLI_EXIT_CODES, type CliExitCode } from "./exit-codes.ts";
import {
  defaultFileExists,
  defaultReadFileText,
  defaultResolveRealPath,
} from "./fs-defaults.ts";
import {
  DEFAULT_CLI_ALIASES,
  formatCommandHelp,
  formatRootHelp,
  generateCliCommands,
  type GeneratedCommandSpec,
} from "./generator.ts";
import {
  defaultCliTranslator,
  type CliFailure,
  type CliTranslator,
} from "./messages.ts";
import {
  createDefaultBrowserOpener,
  executeOpenCommand,
  formatOpenHelp,
  parseOpenCommandArgs,
  type BrowserOpener,
} from "./open-command.ts";
import {
  createDefaultServerLauncher,
  executeServeCommand,
  formatServeHelp,
  parseServeCommandArgs,
  type ServerLauncher,
} from "./serve-command.ts";

export interface CliRuntimeDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
  readonly router: AnyContractRouter;
  readonly aliases: Readonly<Record<string, readonly (readonly string[])[]>>;
  readonly writeStdout: (text: string) => void;
  readonly writeStderr: (text: string) => void;
  readonly readFileText: (filePath: string) => Promise<string | null>;
  readonly resolveRealPath: (filePath: string) => Promise<string | null>;
  readonly fileExists: (filePath: string) => Promise<boolean>;
  readonly fetchImpl?: CliFetchFn;
  readonly openBrowser: BrowserOpener;
  readonly launchServer: ServerLauncher;
  readonly translator: CliTranslator;
}

export function createDefaultCliDeps(
  overrides?: Partial<CliRuntimeDeps>,
): CliRuntimeDeps {
  const env = overrides?.env ?? process.env;
  return {
    env,
    homeDir: overrides?.homeDir ?? env["HOME"] ?? homedir(),
    router: overrides?.router ?? contract,
    aliases: overrides?.aliases ?? DEFAULT_CLI_ALIASES,
    writeStdout:
      overrides?.writeStdout ?? ((text: string) => { process.stdout.write(text); }),
    writeStderr:
      overrides?.writeStderr ?? ((text: string) => { process.stderr.write(text); }),
    readFileText: overrides?.readFileText ?? defaultReadFileText,
    resolveRealPath: overrides?.resolveRealPath ?? defaultResolveRealPath,
    fileExists: overrides?.fileExists ?? defaultFileExists,
    ...(overrides?.fetchImpl !== undefined ? { fetchImpl: overrides.fetchImpl } : {}),
    openBrowser: overrides?.openBrowser ?? createDefaultBrowserOpener(),
    launchServer: overrides?.launchServer ?? createDefaultServerLauncher(),
    translator: overrides?.translator ?? defaultCliTranslator,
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
): Promise<
  | { readonly ok: true; readonly config: ResolvedCliConfig; readonly token: BearerToken }
  | { readonly ok: false; readonly failure: CliFailure }
> {
  const resolved = await resolveCliConfig({
    env: deps.env,
    homeDir: deps.homeDir,
    ...(orcaHomeOverride !== undefined ? { orcaHomeOverride } : {}),
    ...(urlOverride !== undefined ? { urlOverride } : {}),
    readFileText: deps.readFileText,
    translator: deps.translator,
  });
  if (!resolved.ok) {
    return resolved;
  }
  const cred = await resolveCliCredential({
    env: deps.env,
    ownerTokenPath: resolved.config.paths.ownerTokenPath,
    readFileText: deps.readFileText,
    resolveRealPath: deps.resolveRealPath,
    translator: deps.translator,
  });
  if (!cred.ok) {
    return cred;
  }
  return { ok: true, config: resolved.config, token: cred.token };
}

function buildClientOptions(
  deps: CliRuntimeDeps,
  config: ResolvedCliConfig,
  token: BearerToken,
  contractVersion: string,
): {
  readonly router: AnyContractRouter;
  readonly apiBaseUrl: string;
  readonly token: BearerToken;
  readonly contractVersion: string;
  readonly fetchImpl?: CliFetchFn;
  readonly translator: CliTranslator;
} {
  return {
    router: deps.router,
    apiBaseUrl: config.apiBaseUrl,
    token,
    contractVersion,
    ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
    translator: deps.translator,
  };
}

async function runAuthenticatedAction(
  deps: CliRuntimeDeps,
  globals: GlobalCliFlags,
  overrides: { readonly urlOverride?: string; readonly orcaHomeOverride?: string },
  contractVersion: string,
  action: (
    clientOptions: ReturnType<typeof buildClientOptions>,
    ctx: { readonly config: ResolvedCliConfig; readonly token: BearerToken },
  ) => Promise<
    | { readonly ok: true; readonly data: unknown }
    | { readonly ok: false; readonly failure: CliFailure }
  >,
): Promise<CliExitCode> {
  const ctx = await resolveAuthenticatedContext(
    deps,
    overrides.urlOverride ?? globals.url,
    overrides.orcaHomeOverride ?? globals.orcaHome,
  );
  if (!ctx.ok) {
    return emitFailure(deps, ctx.failure);
  }
  const result = await action(
    buildClientOptions(deps, ctx.config, ctx.token, contractVersion),
    ctx,
  );
  if (!result.ok) {
    return emitFailure(deps, result.failure);
  }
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
  if (!parsed.ok) {
    return emitFailure(deps, parsed.failure);
  }
  if (parsed.help || globals.help) {
    deps.writeStdout(formatOpenHelp(contractVersion, deps.translator));
    return CLI_EXIT_CODES.OK;
  }
  return runAuthenticatedAction(
    deps,
    globals,
    parsed,
    contractVersion,
    async (clientOptions, ctx) => {
      const outcome = await executeOpenCommand({
        ...clientOptions,
        baseUrl: ctx.config.baseUrl,
        openBrowser: deps.openBrowser,
      });
      return outcome.ok ? { ok: true, data: outcome.output } : outcome;
    },
  );
}

async function handleServeCommand(
  args: readonly string[],
  globals: GlobalCliFlags,
  contractVersion: string,
  deps: CliRuntimeDeps,
): Promise<CliExitCode> {
  const parsed = parseServeCommandArgs(args, deps.translator);
  if (!parsed.ok) {
    return emitFailure(deps, parsed.failure);
  }
  if (parsed.help || globals.help) {
    deps.writeStdout(formatServeHelp(contractVersion, deps.translator));
    return CLI_EXIT_CODES.OK;
  }
  const orcaHomeOverride = parsed.orcaHomeOverride ?? globals.orcaHome;
  const resolved = await resolveCliConfig({
    env: deps.env,
    homeDir: deps.homeDir,
    ...(orcaHomeOverride !== undefined ? { orcaHomeOverride } : {}),
    ...(parsed.hostOverride !== undefined ? { hostOverride: parsed.hostOverride } : {}),
    ...(parsed.portOverride !== undefined ? { portOverride: parsed.portOverride } : {}),
    readFileText: deps.readFileText,
    translator: deps.translator,
  });
  if (!resolved.ok) {
    return emitFailure(deps, resolved.failure);
  }
  const outcome = await executeServeCommand({
    env: deps.env,
    config: resolved.config,
    ...(orcaHomeOverride !== undefined ? { orcaHomeOverride } : {}),
    fileExists: deps.fileExists,
    launchServer: deps.launchServer,
    translator: deps.translator,
  });
  return outcome.ok ? outcome.exitCode : emitFailure(deps, outcome.failure);
}

async function handleGeneratedCommand(
  command: GeneratedCommandSpec,
  args: readonly string[],
  globals: GlobalCliFlags,
  contractVersion: string,
  deps: CliRuntimeDeps,
): Promise<CliExitCode> {
  const parsed = parseGeneratedCommandArgs(command, args, deps.translator);
  if (!parsed.ok) {
    return emitFailure(deps, parsed.failure);
  }
  if (parsed.help || globals.help) {
    deps.writeStdout(formatCommandHelp(command, contractVersion, deps.translator));
    return CLI_EXIT_CODES.OK;
  }
  return runAuthenticatedAction(
    deps,
    globals,
    parsed,
    contractVersion,
    (clientOptions) =>
      callContractProcedure(clientOptions, command.pathSegments, parsed.input),
  );
}

export async function runOrcaCli(
  argv: readonly string[],
  deps: CliRuntimeDeps = createDefaultCliDeps(),
): Promise<CliExitCode> {
  const contractVersion =
    deps.router === contract ? CONTRACT_VERSION : computeContractVersion(deps.router);
  const commands = generateCliCommands(deps.router, { aliases: deps.aliases });
  const routed = routeCliArgv(argv, commands, deps.translator);
  if (!routed.ok) {
    return emitFailure(deps, routed.failure);
  }
  switch (routed.match.kind) {
    case "root_help":
      deps.writeStdout(formatRootHelp(commands, contractVersion, deps.translator));
      return CLI_EXIT_CODES.OK;
    case "version":
      emitJson(deps.writeStdout, { contractVersion });
      return CLI_EXIT_CODES.OK;
    case "builtin":
      return routed.match.name === "open"
        ? handleOpenCommand(routed.match.args, routed.match.globals, contractVersion, deps)
        : handleServeCommand(routed.match.args, routed.match.globals, contractVersion, deps);
    case "generated":
      return handleGeneratedCommand(
        routed.match.command,
        routed.match.args,
        routed.match.globals,
        contractVersion,
        deps,
      );
  }
}
