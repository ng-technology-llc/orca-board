import {
  AUTHORIZATION_HEADER,
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
} from "@orca-board/contract";
import { SmartCoercionPlugin } from "@orpc/json-schema";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { Hono, type MiddlewareHandler } from "hono";
import type { AgentActionService } from "../service/agent-action-service.ts";
import type { AgentLaunchService } from "../service/agent-launch-service.ts";
import type { AuthService } from "../service/auth-service.ts";
import type { BoardService } from "../service/board-service.ts";
import type { ConversationService } from "../service/conversation-service.ts";
import type { QuestionService } from "../service/question-service.ts";
import {
  createOrpcRouter,
  normalizeOrpcError,
  type ApiLogger,
  type RequestContext,
} from "./orpc-router.ts";

export const API_PREFIX = "/api";

interface BoardStaticAssetPayload {
  readonly body: Uint8Array;
  readonly contentType: string;
  readonly cacheControl: string;
}

type ReadBoardStaticAsset = (
  pathname: string,
) => BoardStaticAssetPayload | null;

export interface CreateHttpAppOptions {
  readonly authService: AuthService;
  readonly boardService: BoardService;
  readonly conversationService?: ConversationService;
  readonly agentActionService?: AgentActionService;
  readonly questionService?: QuestionService;
  readonly agentLaunchService?: AgentLaunchService;
  readonly logger: ApiLogger;
  readonly sseHeartbeatSeconds: number;
  readonly allowedHosts?: readonly string[];
  readonly readBoardStaticAsset?: ReadBoardStaticAsset;
  readonly isShuttingDown?: () => boolean;
  readonly pid?: number;
  readonly startedAt?: string;
}

const BOARD_SHELL_CSP =
  "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'";

const LOOPBACK_HOST_PATTERN = /^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/iu;

function isAllowedHostHeader(
  hostHeader: string | undefined,
  extraAllowedHosts: ReadonlySet<string>,
): boolean {
  if (hostHeader === undefined || hostHeader.trim().length === 0) {
    return true;
  }
  const normalized = hostHeader.trim().toLowerCase();
  return (
    LOOPBACK_HOST_PATTERN.test(normalized) || extraAllowedHosts.has(normalized)
  );
}

function createHostGuardMiddleware(
  extraAllowedHosts: ReadonlySet<string>,
  logger: ApiLogger,
): MiddlewareHandler {
  return async (c, next) => {
    const hostHeader = c.req.header("host");
    if (!isAllowedHostHeader(hostHeader, extraAllowedHosts)) {
      logger.warn("http_rejected_host", { host: hostHeader ?? "" });
      return c.json(
        {
          code: "FORBIDDEN",
          message: "FORBIDDEN",
          data: {
            params: { identity: "owner", procedure: "host_check" },
            retryable: false,
            aiHint: "request_owner_action",
          },
        },
        403,
      );
    }
    await next();
    return undefined;
  };
}

function decorateSseResponse(response: Response): Response {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("text/event-stream")) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-cache, no-transform");
  headers.set("x-accel-buffering", "no");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function mountBoardStaticRoutes(
  app: Hono,
  readAsset: ReadBoardStaticAsset,
): void {
  app.get("*", (c) => {
    const asset = readAsset(c.req.path);
    if (asset === null) {
      return c.json({ code: "NOT_FOUND", message: "NOT_FOUND" }, 404);
    }
    return new Response(new Uint8Array(asset.body), {
      status: 200,
      headers: {
        "content-type": asset.contentType,
        "cache-control": asset.cacheControl,
        "content-security-policy": BOARD_SHELL_CSP,
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      },
    });
  });
}

function createConfiguredOpenApiHandler(
  options: CreateHttpAppOptions,
): OpenAPIHandler<RequestContext> {
  const router = createOrpcRouter({
    authService: options.authService,
    boardService: options.boardService,
    ...(options.conversationService !== undefined
      ? { conversationService: options.conversationService }
      : {}),
    ...(options.agentActionService !== undefined
      ? { agentActionService: options.agentActionService }
      : {}),
    ...(options.questionService !== undefined
      ? { questionService: options.questionService }
      : {}),
    ...(options.agentLaunchService !== undefined
      ? { agentLaunchService: options.agentLaunchService }
      : {}),
    logger: options.logger,
  });
  return new OpenAPIHandler(router, {
    plugins: [
      new SmartCoercionPlugin({
        schemaConverters: [new ZodToJsonSchemaConverter()],
      }),
    ],
    eventIteratorKeepAliveEnabled: true,
    eventIteratorKeepAliveInterval: options.sseHeartbeatSeconds * 1000,
    eventIteratorKeepAliveComment: "heartbeat",
    eventIteratorInitialCommentEnabled: true,
    eventIteratorInitialComment: "connected",
    interceptors: [
      async (interceptOpts) => {
        try {
          return await interceptOpts.next();
        } catch (err: unknown) {
          throw normalizeOrpcError(err, options.logger);
        }
      },
    ],
  });
}

export function createHttpApp(options: CreateHttpAppOptions): Hono {
  const extraAllowedHosts = new Set<string>(
    (options.allowedHosts ?? []).map((host) => host.trim().toLowerCase()),
  );
  const openApiHandler = createConfiguredOpenApiHandler(options);
  const app = new Hono();
  const isShuttingDown = options.isShuttingDown ?? (() => false);
  const pid = options.pid ?? process.pid;
  const startedAt = options.startedAt ?? new Date().toISOString();
  app.use("*", createHostGuardMiddleware(extraAllowedHosts, options.logger));
  app.get("/health", (c) => {
    const shuttingDown = isShuttingDown();
    return c.json(
      { ok: !shuttingDown, shuttingDown, contractVersion: CONTRACT_VERSION, pid, startedAt },
      shuttingDown ? 503 : 200,
    );
  });
  app.all(`${API_PREFIX}/*`, async (c) => {
    if (isShuttingDown()) {
      c.header("retry-after", "1");
      return c.json(
        {
          code: "BACKEND_UNAVAILABLE",
          message: "BACKEND_UNAVAILABLE",
          data: { params: { retryAfterMs: 1000 }, retryable: true, aiHint: "retry_with_backoff" },
        },
        503,
      );
    }
    const context: RequestContext = {
      contractVersionHeader: c.req.header(CONTRACT_VERSION_HEADER),
      authorizationHeader: c.req.header(AUTHORIZATION_HEADER),
      lastEventIdHeader: c.req.header("last-event-id"),
      signal: c.req.raw.signal,
    };
    const result = await openApiHandler.handle(c.req.raw, { prefix: API_PREFIX, context });
    if (result.matched) {
      return decorateSseResponse(result.response);
    }
    return c.json({ code: "NOT_FOUND", message: "NOT_FOUND" }, 404);
  });
  const readAsset = options.readBoardStaticAsset;
  if (readAsset !== undefined) {
    mountBoardStaticRoutes(app, readAsset);
  }
  return app;
}
