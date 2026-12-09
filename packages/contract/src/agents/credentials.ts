import { z } from "zod";
import { BearerTokenSchema } from "../shared/identifiers.ts";
import {
  RoleIdentitySchema,
  StandaloneAgentIdentitySchema,
} from "../shared/identity.ts";

const HttpBackendUrlSchema = z
  .url()
  .refine(
    (raw) => raw.startsWith("http://") || raw.startsWith("https://"),
    "backendUrl must use http:// or https://",
  );

/**
 * Credential file written by `stageRoleAssets` / `stageHookAssets` into
 * `ORCA_TOKEN_FILE` (`role-credential.json` / `hook-credential.json`).
 * Shared between server writers and CLI readers so both sides enforce the exact
 * same schema and carry `backendUrl` for front-gate CLI calls.
 */
export const StagedCredentialFileSchema = z.strictObject({
  token: BearerTokenSchema,
  backendUrl: HttpBackendUrlSchema,
  contractVersion: z.string().min(1).max(64),
  isWorkerRole: z.boolean(),
});
export type StagedCredentialFile = z.infer<typeof StagedCredentialFileSchema>;

const IdentityRestrictedCredentialFileSchema = z.strictObject({
  token: BearerTokenSchema,
  identity: z.union([RoleIdentitySchema, StandaloneAgentIdentitySchema]),
  backendUrl: HttpBackendUrlSchema.optional(),
});

/**
 * Restricted credential file accepted by the CLI inside a herdr-core terminal
 * (`ORCA_TOKEN_FILE`). Strictly rejects bare owner `{ token }` files.
 */
export const RestrictedCredentialFileSchema = z.union([
  StagedCredentialFileSchema,
  IdentityRestrictedCredentialFileSchema,
]);
export type RestrictedCredentialFile = z.infer<
  typeof RestrictedCredentialFileSchema
>;
