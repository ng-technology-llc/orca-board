import type { ErrorMap } from "@orpc/contract";
import { z } from "zod";
import { MachineCodeSchema, WorkGroupIdSchema } from "../shared/identifiers.ts";
import { makeSegment7ErrorData } from "./hub-collab-errors.ts";
import {
  CapabilityNameSchema,
  PositiveRevisionSchema,
  RoleInstanceIdSchema,
  ScopeChangeRequestIdSchema,
} from "../shared/collaboration-identifiers.ts";
import { AgentProviderSchema, RoleKindSchema } from "../shared/vocabulary.ts";

export * from "./hub-collab-errors.ts";

export const WorkGroupNotFoundErrorDataSchema = makeSegment7ErrorData(
  { workGroupId: WorkGroupIdSchema },
  false,
  "verify_work_group_id",
);
export const WORK_GROUP_NOT_FOUND_ERROR = {
  WORK_GROUP_NOT_FOUND: {
    status: 404,
    message: "WORK_GROUP_NOT_FOUND",
    data: WorkGroupNotFoundErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const InvalidWorkGroupStateErrorDataSchema = makeSegment7ErrorData(
  {
    workGroupId: WorkGroupIdSchema,
    currentState: z.string().min(1).max(64),
    expectedState: z.string().min(1).max(64).optional(),
  },
  false,
  "check_work_group_state",
);
export const INVALID_WORK_GROUP_STATE_ERROR = {
  INVALID_WORK_GROUP_STATE: {
    status: 409,
    message: "INVALID_WORK_GROUP_STATE",
    data: InvalidWorkGroupStateErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const PlanRevisionConflictErrorDataSchema = makeSegment7ErrorData(
  {
    workGroupId: WorkGroupIdSchema,
    expectedRevision: PositiveRevisionSchema,
    currentRevision: PositiveRevisionSchema,
  },
  false,
  "refresh_work_group",
);
export const PLAN_REVISION_CONFLICT_ERROR = {
  PLAN_REVISION_CONFLICT: {
    status: 409,
    message: "PLAN_REVISION_CONFLICT",
    data: PlanRevisionConflictErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const ScopeFrozenErrorDataSchema = makeSegment7ErrorData(
  {
    workGroupId: WorkGroupIdSchema,
    scopeRevision: PositiveRevisionSchema,
  },
  false,
  "request_scope_change",
);
export const SCOPE_FROZEN_ERROR = {
  SCOPE_FROZEN: {
    status: 409,
    message: "SCOPE_FROZEN",
    data: ScopeFrozenErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const ScopeChangeRequestNotFoundErrorDataSchema = makeSegment7ErrorData(
  {
    workGroupId: WorkGroupIdSchema,
    requestId: ScopeChangeRequestIdSchema,
  },
  false,
  "refresh_work_group",
);
export const SCOPE_CHANGE_REQUEST_NOT_FOUND_ERROR = {
  SCOPE_CHANGE_REQUEST_NOT_FOUND: {
    status: 404,
    message: "SCOPE_CHANGE_REQUEST_NOT_FOUND",
    data: ScopeChangeRequestNotFoundErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const RoleInstanceNotFoundErrorDataSchema = makeSegment7ErrorData(
  { roleInstanceId: RoleInstanceIdSchema },
  false,
  "verify_role_instance_id",
);
export const ROLE_INSTANCE_NOT_FOUND_ERROR = {
  ROLE_INSTANCE_NOT_FOUND: {
    status: 404,
    message: "ROLE_INSTANCE_NOT_FOUND",
    data: RoleInstanceNotFoundErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const RoleConcurrencyLimitReachedErrorDataSchema = makeSegment7ErrorData(
  { role: RoleKindSchema, limit: z.number().int().min(1) },
  true,
  "wait_for_role_slot",
);
export const ROLE_CONCURRENCY_LIMIT_REACHED_ERROR = {
  ROLE_CONCURRENCY_LIMIT_REACHED: {
    status: 409,
    message: "ROLE_CONCURRENCY_LIMIT_REACHED",
    data: RoleConcurrencyLimitReachedErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const ProviderCapabilityMissingErrorDataSchema = makeSegment7ErrorData(
  {
    provider: AgentProviderSchema,
    role: RoleKindSchema,
    missingCapability: CapabilityNameSchema,
  },
  false,
  "check_provider_capabilities",
);
export const PROVIDER_CAPABILITY_MISSING_ERROR = {
  PROVIDER_CAPABILITY_MISSING: {
    status: 422,
    message: "PROVIDER_CAPABILITY_MISSING",
    data: ProviderCapabilityMissingErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const CrossProviderRequiredErrorDataSchema = makeSegment7ErrorData(
  { role: RoleKindSchema, conflictingProvider: AgentProviderSchema },
  false,
  "check_model_table",
);
export const CROSS_PROVIDER_REQUIRED_ERROR = {
  CROSS_PROVIDER_REQUIRED: {
    status: 409,
    message: "CROSS_PROVIDER_REQUIRED",
    data: CrossProviderRequiredErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const IsolationCheckFailedErrorDataSchema = makeSegment7ErrorData(
  { machineCode: MachineCodeSchema, checkName: CapabilityNameSchema },
  false,
  "resolve_isolation_check",
);
export const ISOLATION_CHECK_FAILED_ERROR = {
  ISOLATION_CHECK_FAILED: {
    status: 412,
    message: "ISOLATION_CHECK_FAILED",
    data: IsolationCheckFailedErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const QuotaPoolExhaustedErrorDataSchema = makeSegment7ErrorData(
  { provider: AgentProviderSchema },
  true,
  "retry_with_backoff",
);
export const QUOTA_POOL_EXHAUSTED_ERROR = {
  QUOTA_POOL_EXHAUSTED: {
    status: 503,
    message: "QUOTA_POOL_EXHAUSTED",
    data: QuotaPoolExhaustedErrorDataSchema,
  },
} as const satisfies ErrorMap;
