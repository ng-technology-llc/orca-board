import {
  isContractProcedure,
  oc,
  type AnyContractProcedure,
  type AnyContractRouter,
  type HTTPMethod,
  type HTTPPath,
} from "@orpc/contract";
import { z } from "zod";
import { COMMON_ERRORS } from "./errors.ts";
import {
  AgentStatusSchema,
  IdentityKindSchema,
  type AgentStatus,
  type IdentityKind,
} from "./vocabulary.ts";

export const BearerAccessSchema = z.strictObject({
  auth: z.literal("bearer"),
  allowedIdentities: z
    .array(IdentityKindSchema)
    .min(1)
    .refine(
      (items) => new Set(items).size === items.length,
      "allowedIdentities must not contain duplicates",
    ),
});

export const OneTimeCodeAccessSchema = z.strictObject({
  auth: z.literal("one_time_code"),
});

export const ProcedureAccessSchema = z.discriminatedUnion("auth", [
  BearerAccessSchema,
  OneTimeCodeAccessSchema,
]);

export type ProcedureAccess =
  | {
      readonly auth: "bearer";
      readonly allowedIdentities: readonly [IdentityKind, ...IdentityKind[]];
    }
  | {
      readonly auth: "one_time_code";
    };

export const ProcedureCliSchema = z.strictObject({
  exposeToAiCli: z.boolean(),
});
export type ProcedureCli = z.infer<typeof ProcedureCliSchema>;

export const ProcedureRateLimitSchema = z.strictObject({
  scope: z.enum(["global"]),
  maxRequests: z.number().int().min(1),
  windowSeconds: z.number().int().min(1),
  invalidateOnFailure: z.boolean(),
});
export type ProcedureRateLimit = z.infer<typeof ProcedureRateLimitSchema>;

export const ProcedureAllowedAgentStatusesSchema = z
  .array(AgentStatusSchema)
  .min(1)
  .refine(
    (items) => new Set(items).size === items.length,
    "allowedAgentStatuses must not contain duplicates",
  );

export interface ProcedureMeta {
  readonly access?: ProcedureAccess;
  readonly cli?: ProcedureCli;
  readonly rateLimit?: ProcedureRateLimit;
  readonly allowedAgentStatuses?: readonly [AgentStatus, ...AgentStatus[]];
}

export interface ProcedureRouteOptions {
  readonly method: HTTPMethod;
  readonly path: HTTPPath;
  readonly summary: string;
  readonly description: string;
  readonly tags: readonly [string, ...string[]];
  readonly successStatus?: number;
  readonly access: ProcedureAccess;
  readonly cli: ProcedureCli;
  readonly rateLimit?: ProcedureRateLimit;
  readonly allowedAgentStatuses?: readonly [AgentStatus, ...AgentStatus[]];
}

export const baseProcedure = oc.$meta<ProcedureMeta>({}).errors(COMMON_ERRORS);

export function defineProcedure(
  options: ProcedureRouteOptions,
): ReturnType<typeof createConfiguredProcedure> {
  return createConfiguredProcedure(options);
}

function createConfiguredProcedure(options: ProcedureRouteOptions) {
  const security =
    options.access.auth === "bearer" ? [{ bearerAuth: [] }] : [];
  const meta: ProcedureMeta = {
    access: options.access,
    cli: options.cli,
    ...(options.rateLimit !== undefined
      ? { rateLimit: options.rateLimit }
      : {}),
    ...(options.allowedAgentStatuses !== undefined
      ? { allowedAgentStatuses: options.allowedAgentStatuses }
      : {}),
  };
  return baseProcedure.meta(meta).route({
    method: options.method,
    path: options.path,
    summary: options.summary,
    description: options.description,
    tags: [...options.tags],
    ...(options.successStatus !== undefined
      ? { successStatus: options.successStatus }
      : {}),
    spec: (spec) => ({
      ...spec,
      security,
      "x-orca-access": options.access,
      "x-orca-cli": options.cli,
      ...(options.rateLimit !== undefined
        ? { "x-orca-rate-limit": options.rateLimit }
        : {}),
      ...(options.allowedAgentStatuses !== undefined
        ? { "x-orca-allowed-statuses": options.allowedAgentStatuses }
        : {}),
    }),
  });
}

export interface ContractProcedureEntry {
  readonly keyPath: string;
  readonly procedure: AnyContractProcedure;
}

function collectProcedures(
  node: AnyContractRouter,
  prefix: readonly string[],
  out: ContractProcedureEntry[],
): void {
  if (isContractProcedure(node)) {
    out.push({ keyPath: prefix.join("."), procedure: node });
    return;
  }
  const entries = Object.entries(node).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  for (const [key, child] of entries) {
    collectProcedures(child, [...prefix, key], out);
  }
}

export function listContractProcedures(
  router: AnyContractRouter,
): readonly ContractProcedureEntry[] {
  const out: ContractProcedureEntry[] = [];
  collectProcedures(router, [], out);
  return out;
}

export function readRecordProperty(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  for (const [entryKey, entryValue] of Object.entries(value)) {
    if (entryKey === key) {
      return entryValue;
    }
  }
  return undefined;
}
