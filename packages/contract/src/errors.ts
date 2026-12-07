import type { ErrorMap } from "@orpc/contract";
import { z } from "zod";
import { AgentIdSchema } from "./identifiers.ts";
import { IdentityKindSchema } from "./vocabulary.ts";

export const ERROR_CODES = [
  "UNAUTHORIZED",
  "FORBIDDEN",
  "CONTRACT_VERSION_MISMATCH",
  "INVALID_INPUT",
  "AGENT_NOT_FOUND",
  "INVALID_ONE_TIME_CODE",
  "BACKEND_UNAVAILABLE",
  "INTERNAL_ERROR",
] as const;

export const ErrorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const AI_HINT_CODES = [
  "check_credentials",
  "request_owner_action",
  "restart_cli",
  "fix_input",
  "verify_agent_id",
  "refresh_one_time_code",
  "retry_with_backoff",
  "report_internal_error",
] as const;

export const AiHintCodeSchema = z.enum(AI_HINT_CODES);
export type AiHintCode = z.infer<typeof AiHintCodeSchema>;

/**
 * Explicit mapping from ErrorCode to #47 bilingual dictionary keys
 * (`errors.message.<lower_snake_case>`), allowing `check:i18n` to verify
 * usage and detect stale keys statically.
 */
export const ERROR_MESSAGE_I18N_KEYS = {
  UNAUTHORIZED: "errors.message.unauthorized",
  FORBIDDEN: "errors.message.forbidden",
  CONTRACT_VERSION_MISMATCH: "errors.message.contract_version_mismatch",
  INVALID_INPUT: "errors.message.invalid_input",
  AGENT_NOT_FOUND: "errors.message.agent_not_found",
  INVALID_ONE_TIME_CODE: "errors.message.invalid_one_time_code",
  BACKEND_UNAVAILABLE: "errors.message.backend_unavailable",
  INTERNAL_ERROR: "errors.message.internal_error",
} as const satisfies Readonly<Record<ErrorCode, `errors.message.${string}`>>;

export type ErrorMessageI18nKey =
  (typeof ERROR_MESSAGE_I18N_KEYS)[ErrorCode];

/**
 * Explicit mapping from AiHintCode to #47 bilingual dictionary keys
 * (`errors.hint.<hint_code>`).
 */
export const AI_HINT_I18N_KEYS = {
  check_credentials: "errors.hint.check_credentials",
  request_owner_action: "errors.hint.request_owner_action",
  restart_cli: "errors.hint.restart_cli",
  fix_input: "errors.hint.fix_input",
  verify_agent_id: "errors.hint.verify_agent_id",
  refresh_one_time_code: "errors.hint.refresh_one_time_code",
  retry_with_backoff: "errors.hint.retry_with_backoff",
  report_internal_error: "errors.hint.report_internal_error",
} as const satisfies Readonly<Record<AiHintCode, `errors.hint.${string}`>>;

export type AiHintI18nKey = (typeof AI_HINT_I18N_KEYS)[AiHintCode];

export const ErrorParamValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
]);
export type ErrorParamValue = z.infer<typeof ErrorParamValueSchema>;

export const ErrorParamsSchema = z.record(z.string(), ErrorParamValueSchema);
export type ErrorParams = z.infer<typeof ErrorParamsSchema>;

/**
 * Unified 4-field error payload for CLI output and cross-layer error handling:
 * machine error code, i18n interpolation params, retryability, and AI hint code.
 */
export const ApiErrorSchema = z.strictObject({
  code: ErrorCodeSchema,
  params: ErrorParamsSchema,
  retryable: z.boolean(),
  aiHint: AiHintCodeSchema,
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

export const EmptyErrorParamsSchema = z.strictObject({});

export const UnauthorizedErrorDataSchema = z.strictObject({
  params: EmptyErrorParamsSchema,
  retryable: z.literal(false),
  aiHint: z.literal("check_credentials"),
});

export const ForbiddenErrorDataSchema = z.strictObject({
  params: z.strictObject({
    identity: IdentityKindSchema,
    procedure: z.string().min(1),
  }),
  retryable: z.literal(false),
  aiHint: z.literal("request_owner_action"),
});

export const ContractVersionMismatchErrorDataSchema = z.strictObject({
  params: z.strictObject({
    clientVersion: z.string().min(1),
    serverVersion: z.string().min(1),
  }),
  retryable: z.literal(false),
  aiHint: z.literal("restart_cli"),
});

export const InvalidInputErrorDataSchema = z.strictObject({
  params: z.strictObject({
    field: z.string().min(1).optional(),
  }),
  retryable: z.literal(false),
  aiHint: z.literal("fix_input"),
});

export const AgentNotFoundErrorDataSchema = z.strictObject({
  params: z.strictObject({
    agentId: AgentIdSchema,
  }),
  retryable: z.literal(false),
  aiHint: z.literal("verify_agent_id"),
});

export const InvalidOneTimeCodeErrorDataSchema = z.strictObject({
  params: EmptyErrorParamsSchema,
  retryable: z.literal(false),
  aiHint: z.literal("refresh_one_time_code"),
});

export const BackendUnavailableErrorDataSchema = z.strictObject({
  params: z.strictObject({
    retryAfterMs: z.number().int().min(1).optional(),
  }),
  retryable: z.literal(true),
  aiHint: z.literal("retry_with_backoff"),
});

export const InternalErrorDataSchema = z.strictObject({
  params: EmptyErrorParamsSchema,
  retryable: z.literal(false),
  aiHint: z.literal("report_internal_error"),
});

export const COMMON_ERRORS = {
  UNAUTHORIZED: {
    status: 401,
    message: "UNAUTHORIZED",
    data: UnauthorizedErrorDataSchema,
  },
  FORBIDDEN: {
    status: 403,
    message: "FORBIDDEN",
    data: ForbiddenErrorDataSchema,
  },
  CONTRACT_VERSION_MISMATCH: {
    status: 426,
    message: "CONTRACT_VERSION_MISMATCH",
    data: ContractVersionMismatchErrorDataSchema,
  },
  INVALID_INPUT: {
    status: 400,
    message: "INVALID_INPUT",
    data: InvalidInputErrorDataSchema,
  },
  BACKEND_UNAVAILABLE: {
    status: 503,
    message: "BACKEND_UNAVAILABLE",
    data: BackendUnavailableErrorDataSchema,
  },
  INTERNAL_ERROR: {
    status: 500,
    message: "INTERNAL_ERROR",
    data: InternalErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const AGENT_NOT_FOUND_ERROR = {
  AGENT_NOT_FOUND: {
    status: 404,
    message: "AGENT_NOT_FOUND",
    data: AgentNotFoundErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const INVALID_ONE_TIME_CODE_ERROR = {
  INVALID_ONE_TIME_CODE: {
    status: 401,
    message: "INVALID_ONE_TIME_CODE",
    data: InvalidOneTimeCodeErrorDataSchema,
  },
} as const satisfies ErrorMap;
