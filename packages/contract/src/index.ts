export type { AnyContractRouter } from "@orpc/contract";
export {
  RestrictedCredentialFileSchema,
  StagedCredentialFileSchema,
  type RestrictedCredentialFile,
  type StagedCredentialFile,
} from "./agents/credentials.ts";
export * from "./agents/owner-credential.ts";
export * from "./agents/shared-config-schema.ts";
export {
  compareAgentSummaries,
  compareProjectGroups,
  groupAndSortProjectAgents,
  groupAndSortProjectItems,
} from "./agents/board-ordering.ts";
export {
  CONTRACT_COMMON_SCHEMAS,
  CONTRACT_VERSION,
  SEGMENT2_COMMON_SCHEMAS,
  SEGMENT2_CONTRACT_VERSION,
  contract,
  createOneTimeCodeProcedure,
  createPairingProcedure,
  exchangeCodeProcedure,
  exchangePairingProcedure,
  listAgentsProcedure,
  listDevicesProcedure,
  markAgentReadProcedure,
  revokeDeviceProcedure,
  segment2Contract,
  subscribeEventsProcedure,
  type Contract,
  type ContractInputs,
  type ContractOutputs,
  type Segment2Contract,
  type Segment2ContractInputs,
  type Segment2ContractOutputs,
} from "./agents/contract.ts";
export {
  CreatePairingInputSchema,
  CreatePairingOutputSchema,
  DeviceSummarySchema,
  ExchangePairingByCodeInputSchema,
  ExchangePairingByShortCodeInputSchema,
  ExchangePairingInputSchema,
  ExchangePairingOutputSchema,
  ListDevicesOutputSchema,
  PAIRING_EXCHANGE_RATE_LIMIT,
  PAIRING_TTL_SECONDS,
  PUBLIC_BOARD_SHELL_ASSETS,
  PublicBoardShellAssetSchema,
  RevokeDeviceInputSchema,
  RevokeDeviceOutputSchema,
  UNAUTHENTICATED_API_PROCEDURES,
  UNAUTHENTICATED_SURFACE_POLICY,
  type CreatePairingInput,
  type CreatePairingOutput,
  type DeviceSummary,
  type ExchangePairingByCodeInput,
  type ExchangePairingByShortCodeInput,
  type ExchangePairingInput,
  type ExchangePairingOutput,
  type ListDevicesOutput,
  type PublicBoardShellAsset,
  type RevokeDeviceInput,
  type RevokeDeviceOutput,
} from "./agents/devices.ts";
export {
  AGENT_NOT_FOUND_ERROR,
  AI_HINT_CODES,
  AI_HINT_I18N_KEYS,
  ALL_AI_HINT_CODES,
  ALL_AI_HINT_I18N_KEYS,
  ALL_ERROR_CODES,
  ALL_ERROR_MESSAGE_I18N_KEYS,
  AgentNotFoundErrorDataSchema,
  AiHintCodeSchema,
  AllAiHintCodeSchema,
  AllApiErrorSchema,
  AllErrorCodeSchema,
  ApiErrorSchema,
  BackendUnavailableErrorDataSchema,
  COMMON_ERRORS,
  ContractVersionMismatchErrorDataSchema,
  DEVICE_NOT_FOUND_ERROR,
  DeviceNotFoundErrorDataSchema,
  ERROR_CODES,
  ERROR_EXIT_CATEGORIES,
  ERROR_EXIT_CATEGORY_VALUES,
  ERROR_MESSAGE_I18N_KEYS,
  EmptyErrorParamsSchema,
  ErrorCodeSchema,
  ErrorParamValueSchema,
  ErrorParamsSchema,
  ForbiddenErrorDataSchema,
  INVALID_ONE_TIME_CODE_ERROR,
  InternalErrorDataSchema,
  InvalidInputErrorDataSchema,
  InvalidOneTimeCodeErrorDataSchema,
  RATE_LIMITED_ERROR,
  RateLimitedErrorDataSchema,
  SEGMENT2_AI_HINT_CODES,
  SEGMENT2_AI_HINT_I18N_KEYS,
  SEGMENT2_ERROR_CODES,
  SEGMENT2_ERROR_MESSAGE_I18N_KEYS,
  UNAUTHORIZED_CONTRACT_POLICY,
  UnauthorizedErrorDataSchema,
  type AiHintCode,
  type AiHintI18nKey,
  type AllAiHintCode,
  type AllAiHintI18nKey,
  type AllApiError,
  type AllErrorCode,
  type AllErrorMessageI18nKey,
  type ApiError,
  type ErrorCode,
  type ErrorExitCategory,
  type ErrorMessageI18nKey,
  type ErrorParamValue,
  type ErrorParams,
} from "./api-definition/errors.ts";
export {
  AgentActivityEventSchema,
  AgentRemovedEventSchema,
  AgentUpsertedEventSchema,
  BoardEventSchema,
  SnapshotEventSchema,
  SubscribeEventsInputSchema,
  decideSseResumeAction,
  shouldApplyBoardEvent,
  type AgentActivityEvent,
  type AgentRemovedEvent,
  type AgentUpsertedEvent,
  type BoardEvent,
  type BoardEventApplyDecision,
  type SnapshotEvent,
  type SseResumeAction,
  type SseResumeCursorState,
  type SubscribeEventsInput,
} from "./agents/events.ts";
export {
  API_PREFIX,
  AUTHORIZATION_HEADER,
  AgentIdSchema,
  BearerTokenSchema,
  CONTRACT_VERSION_HEADER,
  DeviceIdSchema,
  DeviceNameSchema,
  EventSeqSchema,
  IsoTimestampSchema,
  LOCAL_MACHINE_CODE,
  LocalProjectIdSchema,
  MachineCodeSchema,
  OneTimeCodeSchema,
  PAIRING_SHORT_CODE_ALPHABET,
  PAIRING_SHORT_CODE_LENGTH,
  PairingShortCodeSchema,
  PositiveEventSeqSchema,
  ProjectIdSchema,
  RemoteRepoProjectIdSchema,
  TerminalIdSchema,
  WorkGroupIdSchema,
  extractLocalProjectMachineCode,
  extractMachineCode,
  formatPairingShortCode,
  isProjectCompatibleWithMachine,
  isScopedToMachine,
  normalizePairingShortCode,
  type AgentId,
  type BearerToken,
  type DeviceId,
  type DeviceName,
  type EventSeq,
  type IsoTimestamp,
  type LocalProjectId,
  type MachineCode,
  type OneTimeCode,
  type PairingShortCode,
  type PositiveEventSeq,
  type ProjectId,
  type RemoteRepoProjectId,
  type TerminalId,
  type WorkGroupId,
} from "./shared/identifiers.ts";
export {
  IdentitySchema,
  LiaisonRoleIdentitySchema,
  OwnerIdentitySchema,
  RoleIdentitySchema,
  StandaloneAgentIdentitySchema,
  WorkGroupRoleIdentitySchema,
  type Identity,
  type LiaisonRoleIdentity,
  type OwnerIdentity,
  type RoleIdentity,
  type StandaloneAgentIdentity,
  type WorkGroupRoleIdentity,
} from "./shared/identity.ts";
export { parseJson } from "./api-definition/parse-json.ts";
export {
  BearerAccessSchema,
  OneTimeCodeAccessSchema,
  ProcedureAccessSchema,
  ProcedureAllowedAgentStatusesSchema,
  ProcedureCliSchema,
  ProcedureRateLimitSchema,
  ProcedureScopeSchema,
  baseProcedure,
  defineProcedure,
  listContractProcedures,
  type ContractProcedureEntry,
  type ProcedureAccess,
  type ProcedureCli,
  type ProcedureMeta,
  type ProcedureRateLimit,
  type ProcedureRouteOptions,
  type ProcedureScope,
} from "./api-definition/procedure.ts";
export {
  validateContractMetadata,
  type ContractMetadataViolation,
} from "./api-definition/procedure-validate.ts";
export {
  ORIGIN_REMOTE_NAME,
  deriveLocalProjectId,
  deriveRemoteProjectId,
  normalizeGitRemoteUrl,
} from "./agents/remote-url.ts";
export {
  AGENT_ISOLATION_MODES,
  AgentIsolationModeSchema,
  AgentSummarySchema,
  CreateOneTimeCodeOutputSchema,
  ExchangeCodeInputSchema,
  ExchangeCodeOutputSchema,
  ListAgentsOutputSchema,
  MarkAgentReadInputSchema,
  MarkAgentReadOutputSchema,
  ProjectGroupSchema,
  ProjectSummarySchema,
  isAgentMachineReachable,
  type AgentIsolationMode,
  type AgentSummary,
  type CreateOneTimeCodeOutput,
  type ExchangeCodeInput,
  type ExchangeCodeOutput,
  type ListAgentsOutput,
  type MarkAgentReadInput,
  type MarkAgentReadOutput,
  type ProjectGroup,
  type ProjectSummary,
} from "./agents/schemas.ts";
export { sha256Hex } from "./shared/sha256.ts";
export { computeContractVersion } from "./api-definition/version.ts";
export * from "./shared/vocabulary.ts";
export * from "./shared/session-identifiers.ts";
export * from "./conversation/conversation-errors.ts";
export * from "./terminals/terminals.ts";
export * from "./terminals/terminal-events.ts";
export * from "./terminals/terminal-screen-stream.ts";
export * from "./conversation/conversation-blocks.ts";
export * from "./conversation/conversations.ts";
export * from "./conversation/conversation-events.ts";
export * from "./agents/agent-actions.ts";
export * from "./conversation/conversation-contract.ts";
export * from "./questions/question-identifiers.ts";
export * from "./questions/question-errors.ts";
export * from "./questions/question-types.ts";
export * from "./questions/questions.ts";
export * from "./questions/question-events.ts";
export * from "./questions/questions-contract.ts";
export * from "./front-gate/front-gate-identifiers.ts";
export * from "./front-gate/front-gate-errors.ts";
export * from "./front-gate/front-gate-schemas.ts";
export * from "./front-gate/front-gate-events.ts";
export * from "./front-gate/isolation.ts";
export * from "./front-gate/front-gate-contract.ts";
export * from "./shared/collaboration-identifiers.ts";
export * from "./hub/hub-error-catalog.ts";
export * from "./hub/hub-errors.ts";
export * from "./roles/roles.ts";
export * from "./roles/quota.ts";
export * from "./hub/hub-alerts.ts";
export * from "./work-groups/panel-reviews.ts";
export * from "./work-groups/work-groups.ts";
export * from "./work-groups/work-group-io.ts";
export * from "./hub/hub-rules.ts";
export * from "./hub/fast-lane-event-payloads.ts";
export * from "./work-groups/role-communications.ts";
export * from "./work-groups/role-report-records.ts";
export * from "./work-groups/liaison-dossier.ts";
export * from "./hub/hub-access.ts";
export * from "./hub/hub-events.ts";
export * from "./hub/hub-core-procedures.ts";
export * from "./hub/hub-collab-procedures.ts";
export * from "./hub/hub-contract.ts";
export * from "./release/release.ts";
