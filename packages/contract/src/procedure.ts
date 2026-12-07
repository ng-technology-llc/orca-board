import {
  isContractProcedure,
  oc,
  type AnyContractProcedure,
  type AnyContractRouter,
  type HTTPMethod,
  type HTTPPath,
} from "@orpc/contract";
import { z } from "zod";
import { AllErrorCodeSchema, COMMON_ERRORS } from "./errors.ts";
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

export interface ProcedureMeta {
  readonly access?: ProcedureAccess;
  readonly cli?: ProcedureCli;
  readonly rateLimit?: ProcedureRateLimit;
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
  };
  return baseProcedure
    .meta(meta)
    .route({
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

function hasFourFieldErrorDataShape(schema: unknown): boolean {
  if (!(schema instanceof z.ZodType)) {
    return false;
  }
  const jsonSchema = z.toJSONSchema(schema, { unrepresentable: "any" });
  const typeValue = readRecordProperty(jsonSchema, "type");
  const additional = readRecordProperty(jsonSchema, "additionalProperties");
  const required = readRecordProperty(jsonSchema, "required");
  if (typeValue !== "object" || additional !== false || !Array.isArray(required)) {
    return false;
  }
  const requiredSet = new Set(required);
  return (
    requiredSet.size === 3 &&
    requiredSet.has("params") &&
    requiredSet.has("retryable") &&
    requiredSet.has("aiHint")
  );
}

function validateProcedureErrors(
  keyPath: string,
  errorMap: unknown,
  violations: ContractMetadataViolation[],
): void {
  if (typeof errorMap !== "object" || errorMap === null) {
    violations.push({
      procedure: keyPath,
      message: `Procedure "${keyPath}" is missing errorMap; declare unified 4-field errors via defineProcedure`,
    });
    return;
  }
  for (const [code, item] of Object.entries(errorMap).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    if (!AllErrorCodeSchema.safeParse(code).success) {
      violations.push({
        procedure: keyPath,
        message: `Procedure "${keyPath}" declares unregistered error code "${code}"; register it in ALL_ERROR_CODES and ALL_ERROR_MESSAGE_I18N_KEYS`,
      });
      continue;
    }
    const status = readRecordProperty(item, "status");
    const data = readRecordProperty(item, "data");
    const validStatus =
      typeof status === "number" &&
      Number.isInteger(status) &&
      status >= 400 &&
      status <= 599;
    if (!validStatus || !hasFourFieldErrorDataShape(data)) {
      violations.push({
        procedure: keyPath,
        message: `Procedure "${keyPath}" error "${code}" must declare HTTP error status (400..599) and strict 4-field data schema { params, retryable, aiHint }`,
      });
    }
  }
}

function validateProcedureRateLimit(
  keyPath: string,
  meta: unknown,
  accessAuth: "bearer" | "one_time_code" | null,
  errorMap: unknown,
  violations: ContractMetadataViolation[],
): void {
  const rawRateLimit = readRecordProperty(meta, "rateLimit");
  if (rawRateLimit === undefined) {
    if (accessAuth === "one_time_code") {
      violations.push({
        procedure: keyPath,
        message: `Procedure "${keyPath}" uses auth="one_time_code" and must declare rateLimit metadata and RATE_LIMITED error (ADR 0014)`,
      });
    }
    return;
  }
  const parsedRateLimit = ProcedureRateLimitSchema.safeParse(rawRateLimit);
  if (!parsedRateLimit.success) {
    violations.push({
      procedure: keyPath,
      message: `Procedure "${keyPath}" declares invalid rateLimit metadata; use ProcedureRateLimitSchema via defineProcedure`,
    });
    return;
  }
  if (readRecordProperty(errorMap, "RATE_LIMITED") === undefined) {
    violations.push({
      procedure: keyPath,
      message: `Procedure "${keyPath}" declares rateLimit metadata but does not declare RATE_LIMITED error in errorMap`,
    });
  }
}

function validateSingleProcedure(
  entry: ContractProcedureEntry,
  violations: ContractMetadataViolation[],
  unauthenticatedProcedures: string[],
): void {
  const def = entry.procedure["~orpc"];
  const meta: unknown = def.meta;
  const parsedAccess = ProcedureAccessSchema.safeParse(
    readRecordProperty(meta, "access"),
  );
  if (!parsedAccess.success) {
    violations.push({
      procedure: entry.keyPath,
      message: `Procedure "${entry.keyPath}" is missing valid access metadata; declare access via defineProcedure({ access, cli })`,
    });
  } else if (parsedAccess.data.auth !== "bearer") {
    unauthenticatedProcedures.push(entry.keyPath);
  }
  const parsedCli = ProcedureCliSchema.safeParse(
    readRecordProperty(meta, "cli"),
  );
  if (!parsedCli.success) {
    violations.push({
      procedure: entry.keyPath,
      message: `Procedure "${entry.keyPath}" is missing valid cli metadata; declare cli: { exposeToAiCli: boolean } via defineProcedure`,
    });
  } else if (parsedCli.data.exposeToAiCli && parsedAccess.success) {
    const allowsAi =
      parsedAccess.data.auth === "bearer" &&
      parsedAccess.data.allowedIdentities.some((id) => id === "role" || id === "standalone_agent");
    if (!allowsAi) {
      violations.push({
        procedure: entry.keyPath,
        message: `Procedure "${entry.keyPath}" sets cli.exposeToAiCli=true but access does not allow role or standalone_agent`,
      });
    }
  }
  if (def.route.method === undefined || def.route.path === undefined) {
    violations.push({
      procedure: entry.keyPath,
      message: `Procedure "${entry.keyPath}" is missing explicit HTTP method or path in route metadata`,
    });
  }
  const errorMap: unknown = def.errorMap;
  validateProcedureErrors(entry.keyPath, errorMap, violations);
  const accessAuth = parsedAccess.success ? parsedAccess.data.auth : null;
  validateProcedureRateLimit(entry.keyPath, meta, accessAuth, errorMap, violations);
}

export function validateContractMetadata(
  router: AnyContractRouter,
): readonly ContractMetadataViolation[] {
  const violations: ContractMetadataViolation[] = [];
  const unauthenticatedProcedures: string[] = [];
  for (const entry of listContractProcedures(router)) {
    validateSingleProcedure(entry, violations, unauthenticatedProcedures);
  }
  if (unauthenticatedProcedures.length > 1) {
    violations.push({
      procedure: unauthenticatedProcedures.join(", "),
      message: `Contract router declares ${String(unauthenticatedProcedures.length)} unauthenticated procedures (${unauthenticatedProcedures.join(", ")}); ADR 0014 allows at most one unauthenticated exchange endpoint`,
    });
  }
  return violations;
}
