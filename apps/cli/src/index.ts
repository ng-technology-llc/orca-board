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
  resolveSegment2Router,
  resolveSegment5Router,
  type CliFetchFn,
  type OrcaClientOptions,
  type RpcCallResult,
} from "./client.ts";
export {
  CONFIG_FILE_NAME,
  DEFAULT_API_PREFIX,
  DEFAULT_PORT,
  LOOPBACK_HOST,
  OWNER_CREDENTIAL_FILE_NAME,
  collectCandidateOwnerCredentialPaths,
  deriveIsolatedPort,
  resolveCliConfig,
  resolveCliPaths,
  type CliPaths,
  type ResolveCliConfigOptions,
  type ResolveCliConfigResult,
  type ResolvedCliConfig,
} from "./config.ts";
export {
  OwnerCredentialFileSchema,
  RestrictedCredentialFileSchema,
  isInsideHerdrTerminal,
  resolveCliCredential,
  type CredentialResolutionResult,
  type CredentialSource,
  type ResolveCredentialOptions,
} from "./credentials.ts";
export {
  checkDeviceTerminalGuard,
  executeDeviceListCommand,
  executeDeviceRevokeCommand,
  formatDeviceHelp,
  formatDeviceLsHelp,
  formatDeviceRevokeHelp,
  parseDeviceCommandArgs,
  type DeviceCommandArgsResult,
  type ExecuteDeviceRpcOptions,
} from "./device-command.ts";
export {
  CLI_EXIT_CODES,
  mapErrorCodeToExitCode,
  type CliExitCode,
} from "./exit-codes.ts";
export {
  defaultFileExists,
  defaultReadFileOutcome,
  defaultRealPathOutcome,
  defaultStatFileOutcome,
  type FileIdentity,
  type ReadFileOutcome,
  type RealPathOutcome,
  type StatFileOutcome,
} from "./fs-defaults.ts";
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
  createI18nCliTranslator,
  defaultCliTranslator,
  resolveCliLocale,
  type BuildCliFailureOptions,
  type CliDetailKey,
  type CliErrorEnvelope,
  type CliFailure,
  type CliMessageKey,
  type CliTranslator,
} from "./messages.ts";
export {
  buildBoardOpenUrl,
  checkOpenTerminalGuard,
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
  checkPairTerminalGuard,
  checkPairTtyGuard,
  executePairCommand,
  formatPairHelp,
  formatPairingScreenContent,
  parsePairCommandArgs,
  type ExecutePairCommandOptions,
  type PairCommandArgsResult,
  type PairCommandOutcome,
} from "./pair-command.ts";
export {
  ALT_SCREEN_ENTER,
  ALT_SCREEN_EXIT,
  CURSOR_HIDE,
  CURSOR_SHOW,
  SCREEN_CLEAR_HOME,
  createDefaultPairingScreenSession,
  renderTerminalQrCode,
  type PairingScreenExitReason,
  type PairingScreenInputStream,
  type PairingScreenIo,
  type PairingScreenOutputStream,
  type PairingScreenSession,
  type PairingScreenShowOptions,
  type PairingScreenSignalTarget,
} from "./qr.ts";
export {
  createDefaultCliDeps,
  runOrcaCli,
  type CliRuntimeDeps,
} from "./runner.ts";
export {
  checkRunTerminalGuard,
  executeRunCommand,
  formatRunHelp,
  parseRunCommandArgs,
  type ExecuteRunCommandOptions,
  type RunCommandArgsResult,
} from "./run-command.ts";
export {
  checkServeTerminalGuard,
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
export {
  checkServiceTerminalGuard,
  DEFAULT_SERVICE_READY_TIMEOUT_MS,
  executeServiceCommand,
  formatServiceHelp,
  parseServiceCommandArgs,
  type ExecuteServiceCommandOptions,
  type ServiceCommandArgsResult,
} from "./service-command.ts";
export {
  inspectInstalledServiceRuntime,
  parseLaunchdPlistEnvironment,
  parseSystemdEnvFile,
  parseSystemdInlineEnvironment,
  parseSystemdUnitEnvironmentFile,
  type InstalledServiceRuntime,
} from "./service-installed.ts";
export {
  parseLaunchctlPrintOutput,
  parseLingerOutput,
  parseSystemctlShowOutput,
  type ParsedLaunchctlPrint,
  type ParsedSystemdShow,
} from "./service-parsers.ts";
export {
  createDefaultServicePlatformAdapter,
  probeServerHealth,
  waitForServiceReady,
  type CommandExecResult,
  type HealthProbeResult,
  type ManagerRuntimeSnapshot,
  type ServicePlatformAdapter,
  type ServiceReadyOutcome,
} from "./service-platform.ts";
export {
  DEFAULT_DARWIN_LABEL,
  DEFAULT_SERVICE_NAME,
  buildServiceEnvironment,
  buildServicePath,
  normalizeOptionalValue,
  normalizeServicePlatform,
  renderLaunchdPlist,
  renderSystemdEnvFile,
  renderSystemdUnit,
  resolveServiceFiles,
  resolveServiceIdentity,
  validateServiceName,
  type ServiceDefinitionSpec,
  type ServiceIdentity,
  type ServicePaths,
  type ServicePlatform,
} from "./service-spec.ts";
export {
  type ServiceAction,
  type ServiceManagerKind,
  type ServiceMutationOutput,
  type ServiceOpContext,
  type ServiceOpError,
  type ServiceOpErrorKind,
  type ServiceOpResult,
  type ServiceStatusOutput,
} from "./service-types.ts";
export {
  TAILSCALE_ADMIN_DNS_URL,
  checkTailscaleSetup,
  createDefaultTailscaleRunner,
  toPublicTailscaleReport,
  type CheckTailscaleOptions,
  type PublicTailscaleCheckReport,
  type TailscaleCheckIssue,
  type TailscaleCheckMatrix,
  type TailscaleCheckReport,
  type TailscaleCommandOutcome,
  type TailscaleCommandRunner,
  type TailscaleIssueCode,
  type TailscaleReadOnlyArgs,
} from "./tailscale.ts";
export {
  buildTailscaleNotReadyFailure,
  checkTailscaleTerminalGuard,
  formatTailscaleCheckHelp,
  formatTailscaleHelp,
  parseTailscaleCommandArgs,
  type TailscaleCommandArgsResult,
} from "./tailscale-command.ts";
export {
  CliMergedTomlSchema,
  CliOverrideTomlSchema,
  findTomlFieldLine,
  type CliMergedTomlConfig,
} from "./toml-config.ts";
export {
  PINNED_RELEASE_PUBLIC_KEY_FILENAME,
  PINNED_RELEASE_PUBLIC_KEY_PATH,
  computePublicKeyFingerprintHex,
  loadPinnedReleasePublicKey,
  parseEd25519PublicKeyPem,
  type LoadPinnedPublicKeyOptions,
  type LoadPinnedPublicKeyResult,
  type LoadedReleasePublicKey,
  type ParsePublicKeyResult,
} from "./release/public-key.ts";
export {
  verifySignedReleaseManifest,
  type ReleaseVerificationErrorCode,
  type ReleaseVerificationFailure,
  type VerifiedReleaseManifestResult,
  type VerifyReleaseManifestResult,
  type VerifySignedReleaseManifestOptions,
} from "./release/verify.ts";
export {
  computeFileSha256AndSize,
  readInstalledReleaseMetadata,
  verifySignedReleaseArtifact,
  type ReadInstalledMetadataResult,
  type VerifiedReleaseArtifactResult,
  type VerifyReleaseArtifactResult,
  type VerifySignedReleaseArtifactOptions,
} from "./release/artifact-verify.ts";
export {
  extractVerifiedReleaseArchive,
  inspectReleaseArchiveTarGz,
  type ExtractArchiveErrorCode,
  type ExtractVerifiedReleaseArchiveOptions,
  type ExtractVerifiedReleaseArchiveResult,
} from "./release/extract.ts";
export * from "./ai-account/index.ts";
