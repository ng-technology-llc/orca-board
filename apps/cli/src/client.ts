import { ORPCError, isDefinedError } from "@orpc/client";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import {
  AUTHORIZATION_HEADER,
  AiHintCodeSchema,
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  ErrorCodeSchema,
  ErrorParamsSchema,
  type AnyContractRouter,
  type BearerToken,
} from "@orca-board/contract";
import { z } from "zod";
import {
  CLI_DETAIL_I18N_KEYS,
  buildCliFailure,
  type CliFailure,
  type CliTranslator,
} from "./messages.ts";

export type CliFetchFn = (
  request: Request,
  init?: RequestInit,
) => Promise<Response>;

export interface OrcaClientOptions {
  readonly router: AnyContractRouter;
  readonly apiBaseUrl: string;
  readonly token: BearerToken;
  readonly contractVersion?: string;
  readonly fetchImpl?: CliFetchFn;
  readonly translator?: CliTranslator;
}

const ContractErrorDataSchema = z.strictObject({
  params: ErrorParamsSchema,
  retryable: z.boolean(),
  aiHint: AiHintCodeSchema,
});

const NETWORK_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

function extractErrorCode(err: unknown): string | null {
  if (typeof err !== "object" || err === null) {
    return null;
  }
  for (const [key, value] of Object.entries(err)) {
    if (key === "code" && typeof value === "string") {
      return value;
    }
  }
  return null;
}

function isNetworkUnavailableError(err: unknown): boolean {
  if (err instanceof ORPCError) {
    return false;
  }
  const directCode = extractErrorCode(err);
  if (directCode !== null && NETWORK_ERROR_CODES.has(directCode)) {
    return true;
  }
  if (err instanceof Error) {
    const causeCode = extractErrorCode(err.cause);
    if (causeCode !== null && NETWORK_ERROR_CODES.has(causeCode)) {
      return true;
    }
    if (err instanceof TypeError && /fetch failed/iu.test(err.message)) {
      return true;
    }
  }
  return false;
}

function mapStatusToFallbackCode(
  status: number,
): "UNAUTHORIZED" | "FORBIDDEN" | "CONTRACT_VERSION_MISMATCH" | "INVALID_INPUT" | "BACKEND_UNAVAILABLE" | "INTERNAL_ERROR" {
  if (status === 401) return "UNAUTHORIZED";
  if (status === 403) return "FORBIDDEN";
  if (status === 426) return "CONTRACT_VERSION_MISMATCH";
  if (status === 400 || status === 422) return "INVALID_INPUT";
  if (status === 502 || status === 503 || status === 504) return "BACKEND_UNAVAILABLE";
  return "INTERNAL_ERROR";
}

function mapFallbackHint(
  code: "UNAUTHORIZED" | "FORBIDDEN" | "CONTRACT_VERSION_MISMATCH" | "INVALID_INPUT" | "BACKEND_UNAVAILABLE" | "INTERNAL_ERROR",
): "check_credentials" | "request_owner_action" | "restart_cli" | "fix_input" | "retry_with_backoff" | "report_internal_error" {
  switch (code) {
    case "UNAUTHORIZED":
      return "check_credentials";
    case "FORBIDDEN":
      return "request_owner_action";
    case "CONTRACT_VERSION_MISMATCH":
      return "restart_cli";
    case "INVALID_INPUT":
      return "fix_input";
    case "BACKEND_UNAVAILABLE":
      return "retry_with_backoff";
    case "INTERNAL_ERROR":
      return "report_internal_error";
  }
}

export function normalizeTransportError(
  err: unknown,
  endpoint: string,
  translator?: CliTranslator,
): CliFailure {
  if (isDefinedError(err) || err instanceof ORPCError) {
    const parsedCode = ErrorCodeSchema.safeParse(err.code);
    const parsedData = ContractErrorDataSchema.safeParse(err.data);
    if (parsedCode.success && parsedData.success) {
      return buildCliFailure({
        code: parsedCode.data,
        params: parsedData.data.params,
        retryable: parsedData.data.retryable,
        aiHint: parsedData.data.aiHint,
        ...(translator !== undefined ? { translator } : {}),
      });
    }
    const fallbackCode = mapStatusToFallbackCode(err.status);
    return buildCliFailure({
      code: fallbackCode,
      params: { status: err.status },
      retryable: fallbackCode === "BACKEND_UNAVAILABLE",
      aiHint: mapFallbackHint(fallbackCode),
      ...(translator !== undefined ? { translator } : {}),
    });
  }

  if (isNetworkUnavailableError(err)) {
    return buildCliFailure({
      code: "BACKEND_UNAVAILABLE",
      params: { startCommand: "orca serve", endpoint },
      retryable: true,
      aiHint: "retry_with_backoff",
      detailKey: CLI_DETAIL_I18N_KEYS.BACKEND_NOT_RUNNING,
      ...(translator !== undefined ? { translator } : {}),
    });
  }

  return buildCliFailure({
    code: "INTERNAL_ERROR",
    params: {},
    retryable: false,
    aiHint: "report_internal_error",
    ...(translator !== undefined ? { translator } : {}),
  });
}

export type RpcCallResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly failure: CliFailure };

export function createOrcaOpenApiLink(
  options: OrcaClientOptions,
): OpenAPILink<Record<string, never>> {
  const version = options.contractVersion ?? CONTRACT_VERSION;
  const customFetch = options.fetchImpl;
  return new OpenAPILink(options.router, {
    url: options.apiBaseUrl,
    headers: () => ({
      [AUTHORIZATION_HEADER]: `Bearer ${options.token}`,
      [CONTRACT_VERSION_HEADER]: version,
    }),
    ...(customFetch !== undefined
      ? {
          fetch: (request, init) => customFetch(request, init),
        }
      : {}),
  });
}

export async function callContractProcedure(
  options: OrcaClientOptions,
  pathSegments: readonly string[],
  input: unknown,
): Promise<RpcCallResult<unknown>> {
  const link = createOrcaOpenApiLink(options);
  try {
    const data = await link.call(pathSegments, input, { context: {} });
    return { ok: true, data };
  } catch (err: unknown) {
    return {
      ok: false,
      failure: normalizeTransportError(
        err,
        options.apiBaseUrl,
        options.translator,
      ),
    };
  }
}
