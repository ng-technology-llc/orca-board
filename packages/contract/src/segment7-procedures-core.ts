import { defineProcedure } from "./procedure.ts";
import { MACHINE_UNREACHABLE_ERROR } from "./segment3-errors.ts";
import {
  SEGMENT7_BOUND_PROJECT_READ_ACCESS,
  SEGMENT7_BOUND_PROJECT_READ_SCOPE,
  SEGMENT7_OWNER_ONLY_ACCESS,
} from "./segment7-access.ts";
import {
  CROSS_PROVIDER_REQUIRED_ERROR,
  INVALID_WORK_GROUP_STATE_ERROR,
  ISOLATION_CHECK_FAILED_ERROR,
  OWNER_MACHINE_FORBIDDEN_FOR_ROLE_ERROR,
  PLAN_REVISION_CONFLICT_ERROR,
  PROVIDER_CAPABILITY_MISSING_ERROR,
  QUOTA_POOL_EXHAUSTED_ERROR,
  ROLE_CONCURRENCY_LIMIT_REACHED_ERROR,
  ROLE_INSTANCE_NOT_FOUND_ERROR,
  SCOPE_CHANGE_REQUEST_NOT_FOUND_ERROR,
  SCOPE_FROZEN_ERROR,
  WORK_GROUP_NOT_FOUND_ERROR,
} from "./segment7-errors.ts";
import {
  ListRolesInputSchema,
  ListRolesOutputSchema,
  SpawnRoleInputSchema,
  SpawnRoleOutputSchema,
  StopRoleInputSchema,
  StopRoleOutputSchema,
} from "./segment7-roles.ts";
import {
  DecidePlanInputSchema,
  DecidePlanOutputSchema,
  DecideScopeChangeInputSchema,
  DecideScopeChangeOutputSchema,
  GetWorkGroupInputSchema,
  ListWorkGroupsInputSchema,
  ListWorkGroupsOutputSchema,
  RequestScopeChangeInputSchema,
  RequestScopeChangeOutputSchema,
} from "./segment7-workgroup-io.ts";
import { WorkGroupDetailSchema } from "./segment7-workgroups.ts";

export const listWorkGroupsProcedure = defineProcedure({
  method: "GET",
  path: "/work-groups",
  summary: "List work groups, sub-task progress, and active hub alerts",
  description:
    "Returns active (and optionally disbanded) work groups with two-layer state machine summaries, token budget usage, panel review status, and active hub alerts (circuit breakers, model verification mismatches, single-provider fallbacks, unisolated AI account notices). Access scope: owner sees all projects; role sees only its bound projectId.",
  tags: ["work-groups"],
  access: SEGMENT7_BOUND_PROJECT_READ_ACCESS,
  scope: SEGMENT7_BOUND_PROJECT_READ_SCOPE,
  cli: { exposeToAiCli: true },
})
  .input(ListWorkGroupsInputSchema)
  .output(ListWorkGroupsOutputSchema);

export const getWorkGroupProcedure = defineProcedure({
  method: "GET",
  path: "/work-groups/{workGroupId}",
  summary: "Get full status for a work group and its sub-tasks",
  description:
    "Returns full work-group detail including current plan, plain-language scenarios, frozen scope, pending scope-change requests, every sub-task with commit-bound auto-merge facts, active role instances, circuit-breaker counters, alarm deadline, and active hub alerts. Access scope: owner sees all; role sees only work groups in its bound projectId.",
  tags: ["work-groups"],
  access: SEGMENT7_BOUND_PROJECT_READ_ACCESS,
  scope: SEGMENT7_BOUND_PROJECT_READ_SCOPE,
  cli: { exposeToAiCli: true },
})
  .errors(WORK_GROUP_NOT_FOUND_ERROR)
  .input(GetWorkGroupInputSchema)
  .output(WorkGroupDetailSchema);

export const decidePlanProcedure = defineProcedure({
  method: "POST",
  path: "/work-groups/{workGroupId}/plan/decision",
  summary: "Approve, reject, or request changes to a work-group plan",
  description:
    "Owner-only decision endpoint using optimistic concurrency (expectedPlanRevision) to approve, reject, or request changes on the current work-group plan after blind review. Approving atomically freezes plannedScope into backend storage (frozenScope) and acquires scope locks or queues behind conflicting active work groups (awaiting_scope_lock). Role credentials are strictly forbidden.",
  tags: ["work-groups"],
  access: SEGMENT7_OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
})
  .errors({
    ...WORK_GROUP_NOT_FOUND_ERROR,
    ...INVALID_WORK_GROUP_STATE_ERROR,
    ...PLAN_REVISION_CONFLICT_ERROR,
  })
  .input(DecidePlanInputSchema)
  .output(DecidePlanOutputSchema);

export const requestScopeChangeProcedure = defineProcedure({
  method: "POST",
  path: "/work-groups/{workGroupId}/scope/requests",
  summary: "Request a change to a work group's frozen scope",
  description:
    "Allows the bound work-group planner (or the owner) to propose adding or removing paths after scope freeze. Never mutates frozenScope directly; owner approval via workGroups.decideScopeChange is required to re-freeze scope (ADR 0020).",
  tags: ["work-groups"],
  access: {
    auth: "bearer",
    allowedIdentities: ["owner", "role"],
    allowedRoles: ["planner"],
  },
  scope: { owner: "all", role: "bound_work_group" },
  cli: { exposeToAiCli: true },
})
  .errors({
    ...WORK_GROUP_NOT_FOUND_ERROR,
    ...INVALID_WORK_GROUP_STATE_ERROR,
    ...PLAN_REVISION_CONFLICT_ERROR,
    ...SCOPE_FROZEN_ERROR,
  })
  .input(RequestScopeChangeInputSchema)
  .output(RequestScopeChangeOutputSchema);

export const decideScopeChangeProcedure = defineProcedure({
  method: "POST",
  path: "/work-groups/{workGroupId}/scope/requests/{requestId}/decision",
  summary: "Approve or reject a pending frozen-scope change request",
  description:
    "Owner-only endpoint using optimistic concurrency (expectedScopeRevision) to approve or reject a pending scope-change request. Approving increments scopeRevision and atomically re-freezes frozenScope in backend storage. Role credentials are strictly forbidden.",
  tags: ["work-groups"],
  access: SEGMENT7_OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
})
  .errors({
    ...WORK_GROUP_NOT_FOUND_ERROR,
    ...SCOPE_CHANGE_REQUEST_NOT_FOUND_ERROR,
    ...INVALID_WORK_GROUP_STATE_ERROR,
    ...PLAN_REVISION_CONFLICT_ERROR,
  })
  .input(DecideScopeChangeInputSchema)
  .output(DecideScopeChangeOutputSchema);

export const listRolesProcedure = defineProcedure({
  method: "GET",
  path: "/roles",
  summary: "List active and recently stopped role instances",
  description:
    "Returns role instances with provider, configured model, first-turn conversation-file verified model, isolation mode (ai_account vs owner_account_degraded), single-provider fallback flag, wake counters, and opaque accountSlot. Access scope: owner sees all; role sees only roles in its bound projectId.",
  tags: ["roles"],
  access: SEGMENT7_BOUND_PROJECT_READ_ACCESS,
  scope: SEGMENT7_BOUND_PROJECT_READ_SCOPE,
  cli: { exposeToAiCli: true },
})
  .input(ListRolesInputSchema)
  .output(ListRolesOutputSchema);

export const spawnRoleProcedure = defineProcedure({
  method: "POST",
  path: "/roles/spawn",
  summary: "Spawn a role instance on the AI account machine",
  description:
    "Owner-only endpoint to spawn a role using the live model table, provider capability table, cross-provider checker rule, charter agent file, single-run permission whitelist, and AI account isolation check (ADR 0018 & ADR 0020). Role credentials are strictly forbidden and may never spawn terminals on the owner account machine.",
  tags: ["roles"],
  access: SEGMENT7_OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
})
  .errors({
    ...WORK_GROUP_NOT_FOUND_ERROR,
    ...ROLE_CONCURRENCY_LIMIT_REACHED_ERROR,
    ...PROVIDER_CAPABILITY_MISSING_ERROR,
    ...CROSS_PROVIDER_REQUIRED_ERROR,
    ...ISOLATION_CHECK_FAILED_ERROR,
    ...QUOTA_POOL_EXHAUSTED_ERROR,
    ...OWNER_MACHINE_FORBIDDEN_FOR_ROLE_ERROR,
    ...MACHINE_UNREACHABLE_ERROR,
  })
  .input(SpawnRoleInputSchema)
  .output(SpawnRoleOutputSchema);

export const stopRoleProcedure = defineProcedure({
  method: "POST",
  path: "/roles/{roleInstanceId}/stop",
  summary: "Stop a running role instance and release its concurrency slot",
  description:
    "Owner-only endpoint that terminates a role instance and immediately releases its concurrency slot in the model table (ADR 0009 & ADR 0010). Role credentials are strictly forbidden.",
  tags: ["roles"],
  access: SEGMENT7_OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
})
  .errors({
    ...ROLE_INSTANCE_NOT_FOUND_ERROR,
    ...MACHINE_UNREACHABLE_ERROR,
  })
  .input(StopRoleInputSchema)
  .output(StopRoleOutputSchema);
