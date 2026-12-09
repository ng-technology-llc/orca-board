import { BearerTokenSchema } from "@orca-board/contract";
import { z } from "zod";

export const OwnerCredentialFileSchema = z.strictObject({
  token: BearerTokenSchema,
});

export type OwnerCredentialFile = z.infer<typeof OwnerCredentialFileSchema>;
