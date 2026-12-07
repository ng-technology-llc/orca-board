export {
  parseGeneratedCommandArgs,
  type ParseProcedureInputResult,
} from "./arg-input.ts";
export {
  routeCliArgv,
  type GlobalCliFlags,
  type MatchedCommand,
  type RouteArgvResult,
} from "./arg-router.ts";
export {
  callContractProcedure,
  createOrcaOpenApiLink,
  normalizeTransportError,
  type CliFetchFn,
  type OrcaClientOptions,
  type RpcCallResult,
} from "./client.ts";
export {
  CliConfigFileSchema,
  DEFAULT_API_PREFIX,
  DEFAULT_HOST,
  DEFAULT_PORT,
  deriveIsolatedPort,
  resolveCliConfig,
  resolveCliPaths,
  type CliConfigFile,
  type CliPaths,
  type ResolveCliConfigOptions,
  type ResolveCliConfigResult,
  type ResolvedCliConfig,
} from "./config.ts";
export {
  isInsideHerdrTerminal,
  resolveCliCredential,
  type CredentialResolutionResult,
  type CredentialSource,
  type ResolveCredentialOptions,
} from "./credentials.ts";
export {
  CLI_EXIT_CODES,
  mapErrorCodeToExitCode,
  type CliExitCode,
} from "./exit-codes.ts";
export {
  DEFAULT_CLI_ALIASES,
  camelToKebab,
  extractOptionsFromInputSchema,
  formatCommandHelp,
  formatRootHelp,
  generateCliCommands,
  type CliOptionKind,
  type CliOptionSpec,
  type GenerateCliOptions,
  type GeneratedCommandSpec,
} from "./generator.ts";
export {
  CLI_DETAIL_I18N_KEYS,
  buildCliFailure,
  defaultCliTranslator,
  type BuildCliFailureOptions,
  type CliDetailKey,
  type CliErrorEnvelope,
  type CliFailure,
  type CliMessageKey,
  type CliTranslator,
} from "./messages.ts";
export {
  buildBoardOpenUrl,
  createDefaultBrowserOpener,
  executeOpenCommand,
  formatOpenHelp,
  parseOpenCommandArgs,
  resolveBrowserCommand,
  type BrowserOpenOutcome,
  type BrowserOpener,
  type ExecuteOpenCommandOptions,
  type OpenCommandArgsResult,
  type OpenCommandOutput,
} from "./open-command.ts";
export {
  defaultFileExists,
  defaultReadFileText,
  defaultResolveRealPath,
} from "./fs-defaults.ts";
export {
  createDefaultCliDeps,
  runOrcaCli,
  type CliRuntimeDeps,
} from "./runner.ts";
export {
  createDefaultServerLauncher,
  executeServeCommand,
  formatServeHelp,
  parseServeCommandArgs,
  resolveServerEntryPath,
  type ExecuteServeCommandOptions,
  type ServeCommandArgsResult,
  type ServerLaunchSpec,
  type ServerLauncher,
} from "./serve-command.ts";
