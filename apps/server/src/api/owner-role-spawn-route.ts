import { segment7Contract, type Identity } from "@orca-board/contract";
import { CONFIG_FILE_NAME } from "@orca-board/host-runtime";
import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { ORPCError, implement } from "@orpc/server";
import type { AuthService } from "../service/auth-service.ts";
import {
  isConfigValidationError,
  type OwnerRoleSpawnService,
  type RoleRuntimeError,
} from "../service/owner-role-spawn-service.ts";
import {
  buildOpenApiHandlerOptions,
  createContractAuthMiddleware,
  type ApiLogger,
  type ApiRouteHandler,
  type RequestContext,
} from "./orpc-shared.ts";
import { buildOrpcError } from "./segment3-handlers.ts";

function throwRoleRuntimeError(err: RoleRuntimeError): never {
  switch (err.code) {
    case "WORK_GROUP_NOT_FOUND":
      throw buildOrpcError("WORK_GROUP_NOT_FOUND", 404, { workGroupId: err.workGroupId }, false, "verify_work_group_id");
    case "ROLE_INSTANCE_NOT_FOUND":
      throw buildOrpcError("ROLE_INSTANCE_NOT_FOUND", 404, { roleInstanceId: err.roleInstanceId }, false, "verify_role_instance_id");
    case "ROLE_CONCURRENCY_LIMIT_REACHED":
      throw buildOrpcError("ROLE_CONCURRENCY_LIMIT_REACHED", 409, { role: err.role, limit: err.limit }, true, "wait_for_role_slot");
    case "PROVIDER_CAPABILITY_MISSING":
      throw buildOrpcError("PROVIDER_CAPABILITY_MISSING", 422, { provider: err.provider, role: err.role, missingCapability: err.missingCapability }, false, "check_provider_capabilities");
    case "CROSS_PROVIDER_REQUIRED":
      throw buildOrpcError("CROSS_PROVIDER_REQUIRED", 409, { role: err.role, conflictingProvider: err.conflictingProvider }, false, "check_model_table");
    case "ISOLATION_CHECK_FAILED":
      throw buildOrpcError("ISOLATION_CHECK_FAILED", 412, { machineCode: err.machineCode, checkName: err.checkName }, false, "resolve_isolation_check");
    case "OWNER_ACCOUNT_DEGRADED_REQUIRED":
      throw buildOrpcError("OWNER_ACCOUNT_DEGRADED_REQUIRED", 412, { machineCode: err.machineCode }, false, "resolve_isolation_check");
    case "QUOTA_POOL_EXHAUSTED":
      throw buildOrpcError("QUOTA_POOL_EXHAUSTED", 503, { provider: err.provider }, true, "retry_with_backoff");
    case "MACHINE_UNREACHABLE":
      throw buildOrpcError("MACHINE_UNREACHABLE", 503, { machineCode: err.machineCode }, true, "retry_with_backoff");
    case "PROJECT_DIRECTORY_NOT_FOUND":
      throw buildOrpcError(
        "INVALID_INPUT",
        400,
        { field: "projectId", projectId: err.projectId, machineCode: err.machineCode },
        false,
        "fix_input",
      );
  }
}

function mapLiveConfigError(err: unknown): never {
  if (isConfigValidationError(err)) {
    throw buildOrpcError("INVALID_INPUT", 400, { field: CONFIG_FILE_NAME, reason: err.message }, false, "fix_input");
  }
  throw err;
}

function requireIdentity(identity: Identity | null): Identity {
  if (identity === null) {
    throw new ORPCError("INTERNAL_ERROR", {
      status: 500,
      message: "INTERNAL_ERROR",
      data: { params: {}, retryable: false, aiHint: "report_internal_error" },
    });
  }
  return identity;
}

const ownerRoleSpawnRouteContract = {
  roles: segment7Contract.roles,
  quota: segment7Contract.quota,
} as const;

export interface CreateOwnerRoleSpawnRouteOptions {
  readonly authService: AuthService;
  readonly ownerRoleSpawnService: OwnerRoleSpawnService;
  readonly logger: ApiLogger;
}

export function createOwnerRoleSpawnRouteHandler(
  options: CreateOwnerRoleSpawnRouteOptions,
): ApiRouteHandler {
  const guarded = implement(ownerRoleSpawnRouteContract)
    .$context<RequestContext>()
    .use(createContractAuthMiddleware(options.authService, options.logger));
  const router = guarded.router({
    roles: {
      list: guarded.roles.list.handler(({ input, context }) =>
        options.ownerRoleSpawnService.listRoles(requireIdentity(context.identity), input),
      ),
      spawn: guarded.roles.spawn.handler(async ({ input }) => {
        try {
          const res = await options.ownerRoleSpawnService.spawnRole(input);
          if (!res.ok) throwRoleRuntimeError(res);
          return res.output;
        } catch (err: unknown) {
          mapLiveConfigError(err);
        }
      }),
      stop: guarded.roles.stop.handler(async ({ input }) => {
        try {
          const res = await options.ownerRoleSpawnService.stopRole(input);
          if (!res.ok) throwRoleRuntimeError(res);
          return res.output;
        } catch (err: unknown) {
          mapLiveConfigError(err);
        }
      }),
    },
    quota: {
      list: guarded.quota.list.handler(async ({ input }) => {
        try {
          return await options.ownerRoleSpawnService.listQuota(input);
        } catch (err: unknown) {
          mapLiveConfigError(err);
        }
      }),
    },
  });
  return new OpenAPIHandler(router, buildOpenApiHandlerOptions({ logger: options.logger }));
}
