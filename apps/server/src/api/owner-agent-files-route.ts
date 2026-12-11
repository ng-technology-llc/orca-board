import { agentFilesContract, type AgentFilesUnavailableReason } from "@orca-board/contract";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { implement } from "@orpc/server";
import type {
  AgentFilesError,
  AgentFilesService,
} from "../service/agent-files-service.ts";
import type { AuthService } from "../service/auth-service.ts";
import {
  buildOpenApiHandlerOptions,
  createContractAuthMiddleware,
  type ApiLogger,
  type ApiRouteHandler,
  type RequestContext,
} from "./orpc-shared.ts";
import { buildOrpcError } from "./segment3-handlers.ts";

function isRetryableAgentFilesReason(reason: AgentFilesUnavailableReason): boolean {
  return reason !== "not_in_git_repo" && reason !== "git_not_found";
}

function throwAgentFilesError(err: AgentFilesError): never {
  switch (err.code) {
    case "AGENT_NOT_FOUND":
      throw buildOrpcError("AGENT_NOT_FOUND", 404, { agentId: err.agentId }, false, "verify_agent_id");
    case "MACHINE_UNREACHABLE":
      throw buildOrpcError("MACHINE_UNREACHABLE", 503, { machineCode: err.machineCode }, true, "retry_with_backoff");
    case "AGENT_FILES_UNAVAILABLE":
      throw buildOrpcError(
        "AGENT_FILES_UNAVAILABLE",
        502,
        { reason: err.reason },
        isRetryableAgentFilesReason(err.reason),
        "retry_with_backoff",
      );
  }
}

const ownerAgentFilesRouteContract = {
  agents: {
    listFiles: agentFilesContract.agents.listFiles,
  },
} as const;

export interface CreateOwnerAgentFilesRouteOptions {
  readonly authService: AuthService;
  readonly agentFilesService: AgentFilesService;
  readonly logger: ApiLogger;
}

export function createOwnerAgentFilesRouteHandler(
  options: CreateOwnerAgentFilesRouteOptions,
): ApiRouteHandler {
  const guarded = implement(ownerAgentFilesRouteContract)
    .$context<RequestContext>()
    .use(createContractAuthMiddleware(options.authService, options.logger));
  const router = guarded.router({
    agents: {
      listFiles: guarded.agents.listFiles.handler(async ({ input }) => {
        const res = await options.agentFilesService.listFiles(input);
        if (!res.ok) throwAgentFilesError(res);
        return res.output;
      }),
    },
  });
  return new OpenAPIHandler(router, buildOpenApiHandlerOptions({ logger: options.logger }));
}
