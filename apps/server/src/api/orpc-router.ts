import {
  CONTRACT_VERSION, ProcedureAccessSchema, Segment5BoardEventSchema, SubscribeEventsInputSchema,
  contract, defineProcedure, segment3Contract, segment5Contract,
  type Identity, type Segment5BoardEvent,
} from "@orca-board/contract";
import { ORPCError, ValidationError, eventIterator, implement, withEventMeta } from "@orpc/server";
import type { AgentActionService } from "../service/agent-action-service.ts";
import type { AgentLaunchService } from "../service/agent-launch-service.ts";
import type { AuthenticatedCredential, AuthService } from "../service/auth-service.ts";
import type { BoardService } from "../service/board-service.ts";
import type { ConversationService } from "../service/conversation-service.ts";
import type { QuestionService } from "../service/question-service.ts";
import {
  mapSegment3ValidationError, requireService, throwAgentActionError,
  throwConversationError, throwReadTerminalError, wrapConversationEventStream,
} from "./segment3-handlers.ts";
import { throwAgentLaunchError, throwQuestionServiceError } from "./segment5-handlers.ts";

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
  readonly conversationService?: ConversationService;
  readonly agentActionService?: AgentActionService;
  readonly questionService?: QuestionService;
  readonly agentLaunchService?: AgentLaunchService;
  readonly logger: ApiLogger;
}

const serverEventsSubscribeProcedure = defineProcedure({
  method: "GET",
  path: "/events",
  summary: "Subscribe to board events over SSE",
  description: "Streams sequenced board events via Server-Sent Events.",
  tags: ["events"],
  access: { auth: "bearer", allowedIdentities: ["owner"] },
  cli: { exposeToAiCli: false },
})
  .input(SubscribeEventsInputSchema)
  .output(eventIterator(Segment5BoardEventSchema));

const serverContract = {
  agents: { ...contract.agents, ...segment3Contract.agents, ...segment5Contract.agents },
  conversations: segment3Contract.conversations,
  terminals: segment3Contract.terminals,
  questions: segment5Contract.questions,
  events: { subscribe: serverEventsSubscribeProcedure },
  auth: contract.auth,
} as const;

function parseOptionalAfterSeq(
  explicitAfterSeq: number | undefined,
  lastEventIdHeader: string | undefined,
): number | undefined {
  if (explicitAfterSeq !== undefined) return explicitAfterSeq;
  if (lastEventIdHeader === undefined) return undefined;
  const trimmed = lastEventIdHeader.trim();
  if (!/^\d+$/u.test(trimmed)) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function extractFirstValidationField(error: ValidationError): string | undefined {
  const firstIssue = error.issues[0];
  if (firstIssue === undefined || firstIssue.path === undefined) return undefined;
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
      const specialized = mapSegment3ValidationError(error.cause, field);
      if (specialized !== null) return specialized;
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
    data: { params: {}, retryable: false, aiHint: "report_internal_error" },
  });
}

function createGuardedImplementer(options: CreateOrpcRouterOptions) {
  const base = implement(serverContract).$context<RequestContext>();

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

    const parsedAccess = ProcedureAccessSchema.safeParse(procedure["~orpc"].meta.access);
    if (!parsedAccess.success) {
      options.logger.error("procedure_missing_access_metadata", { procedure: path.join(".") });
      throw errors.INTERNAL_ERROR({
        data: { params: {}, retryable: false, aiHint: "report_internal_error" },
      });
    }

    let resolvedAuth: AuthenticatedCredential | null = null;
    if (parsedAccess.data.auth === "bearer") {
      const auth = options.authService.authenticateBearerHeaderWithMeta(context.authorizationHeader);
      if (auth === null) {
        throw errors.UNAUTHORIZED({ data: { params: {}, retryable: false, aiHint: "check_credentials" } });
      }
      if (!parsedAccess.data.allowedIdentities.includes(auth.identity.kind)) {
        throw errors.FORBIDDEN({
          data: { params: { identity: auth.identity.kind, procedure: path.join(".") }, retryable: false, aiHint: "request_owner_action" },
        });
      }
      resolvedAuth = auth;
    }

    return next({ context: { identity: resolvedAuth?.identity ?? null, auth: resolvedAuth } });
  });
}

function requireIdentity(identity: Identity | null): Identity {
  if (identity === null) {
    throw new ORPCError("INTERNAL_ERROR", { status: 500, message: "INTERNAL_ERROR", data: { params: {}, retryable: false, aiHint: "report_internal_error" } });
  }
  return identity;
}

function requireAuth(auth: AuthenticatedCredential | null): AuthenticatedCredential {
  if (auth === null) {
    throw new ORPCError("INTERNAL_ERROR", { status: 500, message: "INTERNAL_ERROR", data: { params: {}, retryable: false, aiHint: "report_internal_error" } });
  }
  return auth;
}

type GuardedImplementer = ReturnType<typeof createGuardedImplementer>;

function buildAgentHandlers(guarded: GuardedImplementer, options: CreateOrpcRouterOptions) {
  return {
    list: guarded.agents.list.handler(({ context }) =>
      options.boardService.listAgents(requireIdentity(context.identity)),
    ),
    markRead: guarded.agents.markRead.handler(({ input, errors }) => {
      const result = options.boardService.markAgentRead(input.agentId, input.upToTurn);
      if (!result.ok) {
        throw errors.AGENT_NOT_FOUND({
          data: { params: { agentId: input.agentId }, retryable: false, aiHint: "verify_agent_id" },
        });
      }
      return result.output;
    }),
    uploadImage: guarded.agents.uploadImage.handler(async ({ input }) => {
      const res = await requireService(options.agentActionService).uploadImage(input);
      if (!res.ok) throwAgentActionError(res);
      return res.output;
    }),
    sendMessage: guarded.agents.sendMessage.handler(async ({ input }) => {
      const res = await requireService(options.agentActionService).sendMessage(input);
      if (!res.ok) throwAgentActionError(res);
      return res.output;
    }),
    interrupt: guarded.agents.interrupt.handler(async ({ input }) => {
      const res = await requireService(options.agentActionService).interruptAgent(input);
      if (!res.ok) throwAgentActionError(res);
      return res.output;
    }),
    launch: guarded.agents.launch.handler(async ({ input }) => {
      const res = await requireService(options.agentLaunchService).launchAgent(input);
      if (!res.ok) throwAgentLaunchError(res);
      return res.output;
    }),
  };
}

function buildQuestionHandlers(guarded: GuardedImplementer, options: CreateOrpcRouterOptions) {
  return {
    register: guarded.questions.register.handler(({ input, context }) => {
      const res = requireService(options.questionService).registerQuestion(requireIdentity(context.identity), input);
      if (!res.ok) throwQuestionServiceError(res);
      return res.output;
    }),
    wait: guarded.questions.wait.handler(async ({ input, context, signal }) => {
      const res = await requireService(options.questionService).waitQuestion(requireIdentity(context.identity), input, signal ?? context.signal);
      if (!res.ok) throwQuestionServiceError(res);
      return res.output;
    }),
    cancel: guarded.questions.cancel.handler(({ input, context }) => {
      const res = requireService(options.questionService).cancelQuestion(requireIdentity(context.identity), input);
      if (!res.ok) throwQuestionServiceError(res);
      return res.output;
    }),
    list: guarded.questions.list.handler(() => requireService(options.questionService).listQuestions()),
    answer: guarded.questions.answer.handler(({ input, context }) => {
      const res = requireService(options.questionService).answerQuestion(requireAuth(context.auth), input);
      if (!res.ok) throwQuestionServiceError(res);
      return res.output;
    }),
  };
}

function buildConversationHandlers(guarded: GuardedImplementer, options: CreateOrpcRouterOptions) {
  return {
    get: guarded.conversations.get.handler(async ({ input, context }) => {
      const res = await requireService(options.conversationService).getConversation(requireIdentity(context.identity), input);
      if (!res.ok) throwConversationError(res);
      return res.output;
    }),
    listSessions: guarded.conversations.listSessions.handler(async ({ input, context }) => {
      const res = await requireService(options.conversationService).listSessions(requireIdentity(context.identity), input.agentId);
      if (!res.ok) throwConversationError(res);
      return res.output;
    }),
    getOutput: guarded.conversations.getOutput.handler(async ({ input, context }) => {
      const res = await requireService(options.conversationService).getOutput(requireIdentity(context.identity), input);
      if (!res.ok) throwConversationError(res);
      return res.output;
    }),
    subscribe: guarded.conversations.subscribe.handler(async function* ({ input, context, signal }) {
      const res = requireService(options.conversationService).subscribeConversation(
        input.agentId, parseOptionalAfterSeq(input.afterSeq, context.lastEventIdHeader), signal ?? context.signal,
      );
      if (!res.ok) throwConversationError(res);
      yield* wrapConversationEventStream(res.stream);
    }),
  };
}

function buildRouter(options: CreateOrpcRouterOptions) {
  const guarded = createGuardedImplementer(options);
  return guarded.router({
    agents: buildAgentHandlers(guarded, options),
    conversations: buildConversationHandlers(guarded, options),
    questions: buildQuestionHandlers(guarded, options),
    terminals: {
      readScreen: guarded.terminals.readScreen.handler(async ({ input }) => {
        const res = await options.boardService.readTerminalScreen(input.terminalId, input.lines);
        if (!res.ok) throwReadTerminalError(res);
        return res.output;
      }),
    },
    events: {
      subscribe: guarded.events.subscribe.handler(async function* ({
        input,
        context,
        signal,
      }): AsyncGenerator<Segment5BoardEvent, void, void> {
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

export function createOrpcRouter(options: CreateOrpcRouterOptions): ServerOrpcRouter {
  return buildRouter(options);
}
