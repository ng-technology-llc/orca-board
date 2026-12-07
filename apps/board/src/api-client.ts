import {
  AUTHORIZATION_HEADER,
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  ERROR_MESSAGE_I18N_KEYS,
  ErrorCodeSchema,
  SEGMENT3_ERROR_CODES,
  Segment3BoardEventSchema,
  SubscribeEventsInputSchema,
  contract,
  defineProcedure,
  segment3Contract,
  type ErrorCode,
  type ErrorMessageI18nKey,
  type Segment3ErrorCode,
} from "@orca-board/contract";
import { ORPCError, createORPCClient } from "@orpc/client";
import { eventIterator, type ContractRouterClient } from "@orpc/contract";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import {
  createTanstackQueryUtils,
  type RouterUtils,
} from "@orpc/tanstack-query";
import { z } from "zod";

const boardEventsSubscribeProcedure = defineProcedure({
  method: "GET",
  path: "/events",
  summary: "Board Segment 3 SSE event stream",
  description: "Client contract procedure for board live SSE events.",
  tags: ["events"],
  access: { auth: "bearer", allowedIdentities: ["owner"] },
  cli: { exposeToAiCli: false },
})
  .input(SubscribeEventsInputSchema)
  .output(eventIterator(Segment3BoardEventSchema));

export const boardClientContract = {
  agents: {
    ...contract.agents,
    ...segment3Contract.agents,
  },
  conversations: segment3Contract.conversations,
  terminals: segment3Contract.terminals,
  events: {
    subscribe: boardEventsSubscribeProcedure,
  },
  auth: contract.auth,
} as const;

export type BoardClientContract = typeof boardClientContract;

export interface BoardClientContext {
  readonly lastEventId?: string;
}

export type BoardContractClient = ContractRouterClient<
  BoardClientContract,
  BoardClientContext
>;

export type BoardOrpcQueryUtils = RouterUtils<BoardContractClient>;

const Segment3ErrorCodeSchema = z.enum(SEGMENT3_ERROR_CODES);

export type BoardApiErrorCode =
  | ErrorCode
  | Segment3ErrorCode
  | "NETWORK_ERROR"
  | "UNKNOWN_ERROR";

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
  const link = new OpenAPILink<BoardClientContext>(boardClientContract, {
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

function classifyOrpcCodeAndStatus(
  code: unknown,
  status: unknown,
): BoardApiErrorCode {
  const parsedCore = ErrorCodeSchema.safeParse(code);
  if (parsedCore.success) {
    return parsedCore.data;
  }
  const parsedSeg3 = Segment3ErrorCodeSchema.safeParse(code);
  if (parsedSeg3.success) {
    return parsedSeg3.data;
  }
  if (status === 401) return "UNAUTHORIZED";
  if (status === 413) return "IMAGE_TOO_LARGE";
  if (status === 415) return "UNSUPPORTED_IMAGE_TYPE";
  if (status === 426) return "CONTRACT_VERSION_MISMATCH";
  if (status === 503) return "BACKEND_UNAVAILABLE";
  return "INTERNAL_ERROR";
}

export function classifyApiError(error: unknown): BoardApiErrorCode {
  if (error instanceof ORPCError) {
    return classifyOrpcCodeAndStatus(error.code, error.status);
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
    case "TERMINAL_NOT_READY":
    case "MACHINE_UNREACHABLE":
      return ERROR_MESSAGE_I18N_KEYS.BACKEND_UNAVAILABLE;
    case "UNKNOWN_ERROR":
      return ERROR_MESSAGE_I18N_KEYS.INTERNAL_ERROR;
    case "TERMINAL_NOT_FOUND":
    case "CONVERSATION_SESSION_NOT_FOUND":
    case "CONVERSATION_OUTPUT_NOT_FOUND":
    case "IMAGE_ATTACHMENT_NOT_FOUND":
      return ERROR_MESSAGE_I18N_KEYS.AGENT_NOT_FOUND;
    case "INVALID_CURSOR":
    case "IMAGE_TOO_LARGE":
    case "UNSUPPORTED_IMAGE_TYPE":
      return ERROR_MESSAGE_I18N_KEYS.INVALID_INPUT;
    case "AGENT_STATUS_NOT_SENDABLE":
    case "AGENT_NOT_RUNNING":
      return ERROR_MESSAGE_I18N_KEYS.FORBIDDEN;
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
