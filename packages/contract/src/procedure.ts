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
import { IdentityKindSchema, type IdentityKind } from "./vocabulary.ts";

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

export interface ProcedureMeta {
  readonly access?: ProcedureAccess;
}

export interface ProcedureRouteOptions {
  readonly method: HTTPMethod;
  readonly path: HTTPPath;
  readonly summary: string;
  readonly description: string;
  readonly tags: readonly [string, ...string[]];
  readonly successStatus?: number;
  readonly access: ProcedureAccess;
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
  return baseProcedure.meta({ access: options.access }).route({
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

export interface ContractMetadataViolation {
  readonly procedure: string;
  readonly message: string;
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

export function validateContractMetadata(
  router: AnyContractRouter,
): readonly ContractMetadataViolation[] {
  const violations: ContractMetadataViolation[] = [];
  for (const entry of listContractProcedures(router)) {
    const def = entry.procedure["~orpc"];
    const meta: unknown = def.meta;
    const access = readRecordProperty(meta, "access");
    const parsedAccess = ProcedureAccessSchema.safeParse(access);
    if (!parsedAccess.success) {
      violations.push({
        procedure: entry.keyPath,
        message: `Procedure "${entry.keyPath}" is missing valid access metadata; declare access via defineProcedure({ access: { auth: "bearer", allowedIdentities: [...] } | { auth: "one_time_code" } })`,
      });
    }
    if (def.route.method === undefined || def.route.path === undefined) {
      violations.push({
        procedure: entry.keyPath,
        message: `Procedure "${entry.keyPath}" is missing explicit HTTP method or path in route metadata`,
      });
    }
  }
  return violations;
}
