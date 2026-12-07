import {
  CONTRACT_VERSION,
  ProcedureAccessSchema,
  contract,
  type BoardEvent,
  type Identity,
} from "@orca-board/contract";
import {
  ORPCError,
  ValidationError,
  implement,
  withEventMeta,
} from "@orpc/server";
import type { AuthService } from "../service/auth-service.ts";
import type { BoardService } from "../service/board-service.ts";

export interface ApiLogger {
  warn(event: string, fields?: Readonly<Record<string, unknown>>): void;
  error(event: string, fields?: Readonly<Record<string, unknown>>): void;
}

export interface RequestContext {
  readonly contractVersionHeader: string | undefined;
  readonly authorizationHeader: string | undefined;
  readonly lastEventIdHeader: string | undefined;
  readonly signal: AbortSignal | undefined;
}

export interface CreateOrpcRouterOptions {
  readonly authService: AuthService;
  readonly boardService: BoardService;
  readonly logger: ApiLogger;
}

function parseOptionalAfterSeq(
  explicitAfterSeq: number | undefined,
  lastEventIdHeader: string | undefined,
): number | undefined {
  if (explicitAfterSeq !== undefined) {
    return explicitAfterSeq;
  }
  if (lastEventIdHeader === undefined) {
    return undefined;
  }
  const trimmed = lastEventIdHeader.trim();
  if (!/^\d+$/u.test(trimmed)) {
    return undefined;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function extractFirstValidationField(error: ValidationError): string | undefined {
  const firstIssue = error.issues[0];
  if (firstIssue === undefined || firstIssue.path === undefined) {
    return undefined;
  }
  const parts = firstIssue.path.map((segment) =>
    typeof segment === "object" && "key" in segment
      ? String(segment.key)
      : String(segment),
  );
  return parts.length > 0 ? parts.join(".") : undefined;
}

export function normalizeOrpcError(error: unknown, logger: ApiLogger): Error {
  if (error instanceof ORPCError) {
    if (error.code === "BAD_REQUEST" && error.cause instanceof ValidationError) {
      const field = extractFirstValidationField(error.cause);
      return new ORPCError("INVALID_INPUT", {
        status: 400,
        message: "INVALID_INPUT",
        data: {
          params: field !== undefined ? { field } : {},
          retryable: false,
          aiHint: "fix_input",
        },
      });
    }
    return error;
  }
  logger.error("api_unhandled_error", { error });
  return new ORPCError("INTERNAL_ERROR", {
    status: 500,
    message: "INTERNAL_ERROR",
    data: {
      params: {},
      retryable: false,
      aiHint: "report_internal_error",
    },
  });
}

function createGuardedImplementer(options: CreateOrpcRouterOptions) {
  const base = implement(contract).$context<RequestContext>();

  return base.use(({ context, next, path, procedure, errors }) => {
    const clientVersion = context.contractVersionHeader?.trim() ?? "";
    if (clientVersion !== CONTRACT_VERSION) {
      throw errors.CONTRACT_VERSION_MISMATCH({
        data: {
          params: {
            clientVersion: clientVersion.length > 0 ? clientVersion : "missing",
            serverVersion: CONTRACT_VERSION,
          },
          retryable: false,
          aiHint: "restart_cli",
        },
      });
    }

    const parsedAccess = ProcedureAccessSchema.safeParse(
      procedure["~orpc"].meta.access,
    );
    if (!parsedAccess.success) {
      options.logger.error("procedure_missing_access_metadata", {
        procedure: path.join("."),
      });
      throw errors.INTERNAL_ERROR({
        data: { params: {}, retryable: false, aiHint: "report_internal_error" },
      });
    }

    let resolvedIdentity: Identity | null = null;
    if (parsedAccess.data.auth === "bearer") {
      const identity = options.authService.authenticateBearerHeader(
        context.authorizationHeader,
      );
      if (identity === null) {
        throw errors.UNAUTHORIZED({
          data: { params: {}, retryable: false, aiHint: "check_credentials" },
        });
      }
      if (!parsedAccess.data.allowedIdentities.includes(identity.kind)) {
        throw errors.FORBIDDEN({
          data: {
            params: { identity: identity.kind, procedure: path.join(".") },
            retryable: false,
            aiHint: "request_owner_action",
          },
        });
      }
      resolvedIdentity = identity;
    }

    return next({ context: { identity: resolvedIdentity } });
  });
}

function buildRouter(options: CreateOrpcRouterOptions) {
  const guarded = createGuardedImplementer(options);
  return guarded.router({
    agents: {
      list: guarded.agents.list.handler(({ context, errors }) => {
        if (context.identity === null) {
          throw errors.INTERNAL_ERROR({
            data: { params: {}, retryable: false, aiHint: "report_internal_error" },
          });
        }
        return options.boardService.listAgents(context.identity);
      }),
      markRead: guarded.agents.markRead.handler(({ input, errors }) => {
        const result = options.boardService.markAgentRead(input.agentId, input.upToTurn);
        if (!result.ok) {
          throw errors.AGENT_NOT_FOUND({
            data: { params: { agentId: input.agentId }, retryable: false, aiHint: "verify_agent_id" },
          });
        }
        return result.output;
      }),
    },
    events: {
      subscribe: guarded.events.subscribe.handler(async function* ({
        input,
        context,
        signal,
      }): AsyncGenerator<BoardEvent, void, void> {
        const afterSeq = parseOptionalAfterSeq(input.afterSeq, context.lastEventIdHeader);
        for await (const event of options.boardService.subscribeEvents(afterSeq, signal ?? context.signal)) {
          yield withEventMeta(event, { id: String(event.seq) });
        }
      }),
    },
    auth: {
      createOneTimeCode: guarded.auth.createOneTimeCode.handler(() =>
        options.authService.createOneTimeCode(),
      ),
      exchangeCode: guarded.auth.exchangeCode.handler(({ input, errors }) => {
        const exchanged = options.authService.exchangeOneTimeCode(input.code);
        if (exchanged === null) {
          throw errors.INVALID_ONE_TIME_CODE({
            data: { params: {}, retryable: false, aiHint: "refresh_one_time_code" },
          });
        }
        return exchanged;
      }),
    },
  });
}

export type ServerOrpcRouter = ReturnType<typeof buildRouter>;

export function createOrpcRouter(
  options: CreateOrpcRouterOptions,
): ServerOrpcRouter {
  return buildRouter(options);
}
