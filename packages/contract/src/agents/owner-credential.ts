import { z } from "zod";
import { BearerTokenSchema } from "../shared/identifiers.ts";

export const OwnerCredentialFileSchema = z.strictObject({
  token: BearerTokenSchema,
});

export type OwnerCredentialFile = z.infer<typeof OwnerCredentialFileSchema>;
