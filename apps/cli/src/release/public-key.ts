import { createHash, createPublicKey, type KeyObject } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RELEASE_PUBLIC_KEY_REPO_PATH } from "@orca-board/contract";
import { defaultReadFileOutcome } from "../shared/fs-defaults.ts";

export const PINNED_RELEASE_PUBLIC_KEY_FILENAME = "release-signing.pub.pem";
export const PINNED_RELEASE_PUBLIC_KEY_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  PINNED_RELEASE_PUBLIC_KEY_FILENAME,
);

export interface LoadedReleasePublicKey {
  readonly pem: string;
  readonly fingerprintHex: string;
  readonly keyObject: KeyObject;
}

export type ParsePublicKeyResult =
  | { readonly ok: true; readonly key: LoadedReleasePublicKey }
  | { readonly ok: false; readonly reason: string };

export type LoadPinnedPublicKeyResult =
  | { readonly ok: true; readonly key: LoadedReleasePublicKey }
  | {
      readonly ok: false;
      readonly code: "PUBLIC_KEY_MISSING" | "PUBLIC_KEY_INVALID";
      readonly expectedPath: string;
      readonly message: string;
    };

export interface LoadPinnedPublicKeyOptions {
  readonly publicKeyPath?: string;
  readonly readFileText?: (filePath: string) => Promise<string | null>;
}

export function computePublicKeyFingerprintHex(keyObject: KeyObject): string {
  const spkiDer = keyObject.export({ type: "spki", format: "der" });
  return createHash("sha256").update(spkiDer).digest("hex");
}

export function parseEd25519PublicKeyPem(pem: string): ParsePublicKeyResult {
  const trimmed = pem.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: "Public key PEM content is empty." };
  }
  let keyObject: KeyObject;
  try {
    keyObject = createPublicKey(trimmed);
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `Invalid public key PEM (${detail}).` };
  }
  if (keyObject.type !== "public" || keyObject.asymmetricKeyType !== "ed25519") {
    return {
      ok: false,
      reason: `Release signing key must be an Ed25519 public key (got ${keyObject.type}/${keyObject.asymmetricKeyType ?? "unknown"}).`,
    };
  }
  const normalizedPem = keyObject.export({ type: "spki", format: "pem" });
  return {
    ok: true,
    key: {
      pem: normalizedPem,
      fingerprintHex: computePublicKeyFingerprintHex(keyObject),
      keyObject,
    },
  };
}

async function defaultReadOptionalUtf8(filePath: string): Promise<string | null> {
  const outcome = await defaultReadFileOutcome(filePath);
  if (outcome.ok) return outcome.text;
  if (outcome.kind === "not_found") return null;
  throw new Error(`FS error (${outcome.code})`);
}

export async function loadPinnedReleasePublicKey(
  options?: LoadPinnedPublicKeyOptions,
): Promise<LoadPinnedPublicKeyResult> {
  const expectedPath = options?.publicKeyPath ?? PINNED_RELEASE_PUBLIC_KEY_PATH;
  const readText = options?.readFileText ?? defaultReadOptionalUtf8;
  let rawPem: string | null;
  try {
    rawPem = await readText(expectedPath);
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      code: "PUBLIC_KEY_INVALID",
      expectedPath,
      message: `Failed to read release signing public key at ${expectedPath} (${detail}).`,
    };
  }
  if (rawPem === null || rawPem.trim().length === 0) {
    return {
      ok: false,
      code: "PUBLIC_KEY_MISSING",
      expectedPath,
      message: `Release signing public key is missing (${RELEASE_PUBLIC_KEY_REPO_PATH}). The owner must generate the Ed25519 signing key pair and commit the public key before releasing or verifying.`,
    };
  }
  const parsed = parseEd25519PublicKeyPem(rawPem);
  if (!parsed.ok) {
    return {
      ok: false,
      code: "PUBLIC_KEY_INVALID",
      expectedPath,
      message: `Invalid release signing public key at ${expectedPath}: ${parsed.reason}`,
    };
  }
  return { ok: true, key: parsed.key };
}
