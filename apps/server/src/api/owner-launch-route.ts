import { segment5Contract } from "@orca-board/contract";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { implement } from "@orpc/server";
import type { AgentLaunchError, AgentLaunchService } from "../service/agent-launch-service.ts";
import type { AuthService } from "../service/auth-service.ts";
import {
  buildOpenApiHandlerOptions,
  createContractAuthMiddleware,
  type ApiLogger,
  type ApiRouteHandler,
  type RequestContext,
} from "./orpc-shared.ts";
import { buildOrpcError } from "./segment3-handlers.ts";

function throwAgentLaunchError(err: AgentLaunchError): never {
  switch (err.code) {
    case "LAUNCH_PROVIDER_UNSUPPORTED":
      throw buildOrpcError("LAUNCH_PROVIDER_UNSUPPORTED", 400, { provider: err.provider }, false, "fix_input");
    case "MACHINE_NOT_FOUND":
      throw buildOrpcError("MACHINE_NOT_FOUND", 404, { machine: err.machine }, false, "verify_machine_target");
    case "MACHINE_UNREACHABLE":
      throw buildOrpcError("MACHINE_UNREACHABLE", 503, { machineCode: err.machineCode }, true, "retry_with_backoff");
    case "ISOLATION_CHECK_FAILED":
      throw buildOrpcError("ISOLATION_CHECK_FAILED", 412, { machineCode: err.machineCode, checkName: err.checkName }, false, "resolve_isolation_check");
    case "OWNER_ACCOUNT_DEGRADED_REQUIRED":
      throw buildOrpcError("OWNER_ACCOUNT_DEGRADED_REQUIRED", 412, { machineCode: err.machineCode }, false, "resolve_isolation_check");
    case "AGENT_LAUNCH_FAILED":
      throw buildOrpcError("AGENT_LAUNCH_FAILED", 502, { reason: err.reason }, true, "retry_with_backoff");
  }
}

const ownerLaunchRouteContract = {
  agents: {
    launch: segment5Contract.agents.launch,
  },
} as const;

export interface CreateOwnerLaunchRouteOptions {
  readonly authService: AuthService;
  readonly agentLaunchService: AgentLaunchService;
  readonly logger: ApiLogger;
}

export function createOwnerLaunchRouteHandler(
  options: CreateOwnerLaunchRouteOptions,
): ApiRouteHandler {
  const guarded = implement(ownerLaunchRouteContract)
    .$context<RequestContext>()
    .use(createContractAuthMiddleware(options.authService, options.logger));
  const router = guarded.router({
    agents: {
      launch: guarded.agents.launch.handler(async ({ input }) => {
        const res = await options.agentLaunchService.launchAgent(input);
        if (!res.ok) throwAgentLaunchError(res);
        return res.output;
      }),
    },
  });
  return new OpenAPIHandler(router, buildOpenApiHandlerOptions({ logger: options.logger }));
}
