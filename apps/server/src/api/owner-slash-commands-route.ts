import { slashCommandsContract } from "@orca-board/contract";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { implement } from "@orpc/server";
import type {
  AgentSlashCommandsError,
  AgentSlashCommandsService,
} from "../service/agent-slash-commands-service.ts";
import type { AuthService } from "../service/auth-service.ts";
import {
  buildOpenApiHandlerOptions,
  createContractAuthMiddleware,
  type ApiLogger,
  type ApiRouteHandler,
  type RequestContext,
} from "./orpc-shared.ts";
import { buildOrpcError } from "./segment3-handlers.ts";

function throwSlashCommandsError(err: AgentSlashCommandsError): never {
  switch (err.code) {
    case "AGENT_NOT_FOUND":
      throw buildOrpcError("AGENT_NOT_FOUND", 404, { agentId: err.agentId }, false, "verify_agent_id");
    case "MACHINE_UNREACHABLE":
      throw buildOrpcError("MACHINE_UNREACHABLE", 503, { machineCode: err.machineCode }, true, "retry_with_backoff");
    case "SLASH_COMMANDS_UNAVAILABLE":
      throw buildOrpcError("SLASH_COMMANDS_UNAVAILABLE", 502, { reason: err.reason }, true, "retry_with_backoff");
  }
}

const ownerSlashCommandsRouteContract = {
  agents: {
    listSlashCommands: slashCommandsContract.agents.listSlashCommands,
  },
} as const;

export interface CreateOwnerSlashCommandsRouteOptions {
  readonly authService: AuthService;
  readonly agentSlashCommandsService: AgentSlashCommandsService;
  readonly logger: ApiLogger;
}

export function createOwnerSlashCommandsRouteHandler(
  options: CreateOwnerSlashCommandsRouteOptions,
): ApiRouteHandler {
  const guarded = implement(ownerSlashCommandsRouteContract)
    .$context<RequestContext>()
    .use(createContractAuthMiddleware(options.authService, options.logger));
  const router = guarded.router({
    agents: {
      listSlashCommands: guarded.agents.listSlashCommands.handler(async ({ input }) => {
        const res = await options.agentSlashCommandsService.listSlashCommands(input);
        if (!res.ok) throwSlashCommandsError(res);
        return res.output;
      }),
    },
  });
  return new OpenAPIHandler(router, buildOpenApiHandlerOptions({ logger: options.logger }));
}
