import {
  AUTHORIZATION_HEADER,
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  ERROR_MESSAGE_I18N_KEYS,
  ErrorCodeSchema,
  contract,
  type Contract,
  type ErrorCode,
  type ErrorMessageI18nKey,
} from "@orca-board/contract";
import { ORPCError, createORPCClient } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import {
  createTanstackQueryUtils,
  type RouterUtils,
} from "@orpc/tanstack-query";

export interface BoardClientContext {
  readonly lastEventId?: string;
}

export type BoardContractClient = ContractRouterClient<
  Contract,
  BoardClientContext
>;

export type BoardOrpcQueryUtils = RouterUtils<BoardContractClient>;

export type BoardApiErrorCode = ErrorCode | "NETWORK_ERROR" | "UNKNOWN_ERROR";

export interface CreateBoardApiClientOptions {
  readonly baseUrl: string;
  readonly getToken: () => string | null;
  readonly fetch?: typeof globalThis.fetch;
}

export interface BoardApiClientBundle {
  readonly client: BoardContractClient;
  readonly orpc: BoardOrpcQueryUtils;
}

function normalizeApiUrl(baseUrl: string): string {
  const trimmed = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  return `${trimmed}/api`;
}

export function createBoardApiClient(
  options: CreateBoardApiClientOptions,
): BoardApiClientBundle {
  const link = new OpenAPILink<BoardClientContext>(contract, {
    url: normalizeApiUrl(options.baseUrl),
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    headers: ({ context }): Record<string, string> => {
      const headers: Record<string, string> = {
        [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      };
      const token = options.getToken();
      if (token !== null && token.length > 0) {
        headers[AUTHORIZATION_HEADER] = `Bearer ${token}`;
      }
      if (context.lastEventId !== undefined && context.lastEventId.length > 0) {
        headers["last-event-id"] = context.lastEventId;
      }
      return headers;
    },
  });

  const client: BoardContractClient = createORPCClient(link);
  const orpc: BoardOrpcQueryUtils = createTanstackQueryUtils(client);
  return { client, orpc };
}

export function classifyApiError(error: unknown): BoardApiErrorCode {
  if (error instanceof ORPCError) {
    const parsedCode = ErrorCodeSchema.safeParse(error.code);
    if (parsedCode.success) {
      return parsedCode.data;
    }
    if (error.status === 401) {
      return "UNAUTHORIZED";
    }
    if (error.status === 426) {
      return "CONTRACT_VERSION_MISMATCH";
    }
    if (error.status === 503) {
      return "BACKEND_UNAVAILABLE";
    }
    return "INTERNAL_ERROR";
  }
  if (error instanceof TypeError) {
    return "NETWORK_ERROR";
  }
  return "UNKNOWN_ERROR";
}

export function getErrorMessageKey(
  code: BoardApiErrorCode,
): ErrorMessageI18nKey {
  switch (code) {
    case "NETWORK_ERROR":
      return ERROR_MESSAGE_I18N_KEYS.BACKEND_UNAVAILABLE;
    case "UNKNOWN_ERROR":
      return ERROR_MESSAGE_I18N_KEYS.INTERNAL_ERROR;
    case "UNAUTHORIZED":
    case "FORBIDDEN":
    case "CONTRACT_VERSION_MISMATCH":
    case "INVALID_INPUT":
    case "AGENT_NOT_FOUND":
    case "INVALID_ONE_TIME_CODE":
    case "BACKEND_UNAVAILABLE":
    case "INTERNAL_ERROR":
      return ERROR_MESSAGE_I18N_KEYS[code];
  }
}
