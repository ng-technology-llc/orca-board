import { expect, it } from "vitest";
import { OwnerCredentialFileSchema } from "./owner-credential.ts";

it("accepts a valid owner credential object and rejects extra keys", () => {
  const token = "orca_test_owner_token_12345678901234567890";
  expect(OwnerCredentialFileSchema.safeParse({ token }).success).toBe(true);
  expect(OwnerCredentialFileSchema.safeParse({ token, extra: 1 }).success).toBe(false);
  expect(OwnerCredentialFileSchema.safeParse({ token: "short" }).success).toBe(false);
});
