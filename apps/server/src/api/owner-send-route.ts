import { segment3Contract } from "@orca-board/contract";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { implement } from "@orpc/server";
import type { AuthService } from "../service/auth-service.ts";
import type { OwnerSendService } from "../service/owner-send-service.ts";
import {
  buildOpenApiHandlerOptions,
  createContractAuthMiddleware,
  type ApiLogger,
  type ApiRouteHandler,
  type RequestContext,
} from "./orpc-shared.ts";
import { throwAgentActionError } from "./segment3-handlers.ts";

const ownerSendRouteContract = {
  agents: {
    sendMessage: segment3Contract.agents.sendMessage,
  },
} as const;

export interface CreateOwnerSendRouteOptions {
  readonly authService: AuthService;
  readonly ownerSendService: OwnerSendService;
  readonly logger: ApiLogger;
}

export function createOwnerSendRouteHandler(
  options: CreateOwnerSendRouteOptions,
): ApiRouteHandler {
  const guarded = implement(ownerSendRouteContract)
    .$context<RequestContext>()
    .use(createContractAuthMiddleware(options.authService, options.logger));
  const router = guarded.router({
    agents: {
      sendMessage: guarded.agents.sendMessage.handler(async ({ input }) => {
        const res = await options.ownerSendService.sendMessage(input);
        if (!res.ok) throwAgentActionError(res);
        return res.output;
      }),
    },
  });
  return new OpenAPIHandler(router, buildOpenApiHandlerOptions({ logger: options.logger }));
}
