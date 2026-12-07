import { segment6Contract } from "@orca-board/contract";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { ORPCError, implement } from "@orpc/server";
import type { AuthenticatedCredential, AuthService } from "../service/auth-service.ts";
import type { FrontGateService } from "../service/front-gate/front-gate-types.ts";
import { throwFrontGateServiceError } from "./front-gate-handlers.ts";
import {
  buildOpenApiHandlerOptions,
  createContractAuthMiddleware,
  type ApiLogger,
  type ApiRouteHandler,
  type RequestContext,
} from "./orpc-shared.ts";

export interface CreateFrontGateRouteOptions {
  readonly authService: AuthService;
  readonly frontGateService: FrontGateService;
  readonly logger: ApiLogger;
}

function requireAuth(auth: AuthenticatedCredential | null): AuthenticatedCredential {
  if (auth === null) {
    throw new ORPCError("INTERNAL_ERROR", {
      status: 500,
      message: "INTERNAL_ERROR",
      data: { params: {}, retryable: false, aiHint: "report_internal_error" },
    });
  }
  return auth;
}

export function createFrontGateRouteHandler(
  options: CreateFrontGateRouteOptions,
): ApiRouteHandler {
  const guarded = implement(segment6Contract)
    .$context<RequestContext>()
    .use(createContractAuthMiddleware(options.authService, options.logger));
  const router = guarded.router({
    frontGate: {
      pushCode: guarded.frontGate.pushCode.handler(async ({ input, context }) => {
        const res = await options.frontGateService.pushCode(requireAuth(context.auth), input);
        if (!res.ok) throwFrontGateServiceError(res);
        return res.output;
      }),
      githubProxy: guarded.frontGate.githubProxy.handler(async ({ input, context }) => {
        const res = await options.frontGateService.githubProxy(requireAuth(context.auth), input);
        if (!res.ok) throwFrontGateServiceError(res);
        return res.output;
      }),
      researchProxy: guarded.frontGate.researchProxy.handler(async ({ input, context }) => {
        const res = await options.frontGateService.researchProxy(requireAuth(context.auth), input);
        if (!res.ok) throwFrontGateServiceError(res);
        return res.output;
      }),
      listBlocked: guarded.frontGate.listBlocked.handler(({ input }) =>
        options.frontGateService.listBlocked(input),
      ),
      approveBlocked: guarded.frontGate.approveBlocked.handler(({ input, context }) => {
        const res = options.frontGateService.approveBlocked(requireAuth(context.auth), input);
        if (!res.ok) throwFrontGateServiceError(res);
        return res.output;
      }),
      getIsolationStatus: guarded.frontGate.getIsolationStatus.handler(() =>
        options.frontGateService.getIsolationStatus(),
      ),
    },
  });
  return new OpenAPIHandler(router, buildOpenApiHandlerOptions({ logger: options.logger }));
}
