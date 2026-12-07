import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { BearerTokenSchema, parseJson } from "@orca-board/contract";
import { z } from "zod";

const OwnerCredentialFileSchema = z.strictObject({
  token: BearerTokenSchema,
});

type ReadOwnerCredentialOutcome =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly reason: string };

export interface OwnerCredentialFilePort {
  readToken(): ReadOwnerCredentialOutcome;
  writeToken(token: string): void;
}

export function createOwnerCredentialFileStore(
  filePath: string,
): OwnerCredentialFilePort {
  return {
    readToken(): ReadOwnerCredentialOutcome {
      try {
        const raw = readFileSync(filePath, "utf8");
        return { ok: true, token: parseJson(raw, OwnerCredentialFileSchema).token };
      } catch (err: unknown) {
        const reason = err instanceof Error ? err.message : String(err);
        return { ok: false, reason };
      }
    },
    writeToken(token: string): void {
      mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
      writeFileSync(filePath, `${JSON.stringify({ token })}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      chmodSync(filePath, 0o600);
    },
  };
}
