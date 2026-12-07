import { createHash, timingSafeEqual, verify } from "node:crypto";
import {
  MAX_RELEASE_SEQ,
  ReleaseManifestSchema,
  ReleaseSignatureFileSchema,
  buildReleaseSigningPayload,
  parseJson,
  serializeReleaseManifest,
  type ReleaseManifest,
  type ReleaseSignatureFile,
} from "@orca-board/contract";
import {
  loadPinnedReleasePublicKey,
  parseEd25519PublicKeyPem,
  type LoadedReleasePublicKey,
} from "./public-key.ts";

export type ReleaseVerificationErrorCode =
  | "PUBLIC_KEY_MISSING"
  | "PUBLIC_KEY_INVALID"
  | "MANIFEST_INVALID"
  | "MANIFEST_NON_CANONICAL"
  | "SIGNATURE_INVALID"
  | "KEY_FINGERPRINT_MISMATCH"
  | "MANIFEST_HASH_MISMATCH"
  | "SIGNATURE_VERIFICATION_FAILED"
  | "SEQUENCE_REQUIRED"
  | "SEQUENCE_ROLLBACK"
  | "VERSION_MISMATCH"
  | "TAG_MISMATCH"
  | "TARGET_NOT_FOUND"
  | "ARTIFACT_UNREADABLE"
  | "ARTIFACT_SIZE_MISMATCH"
  | "ARTIFACT_SHA256_MISMATCH";

export interface ReleaseVerificationFailure {
  readonly ok: false;
  readonly code: ReleaseVerificationErrorCode;
  readonly message: string;
  readonly installedSeq?: number;
  readonly candidateSeq?: number;
}

export interface VerifiedReleaseManifestResult {
  readonly ok: true;
  readonly manifest: ReleaseManifest;
  readonly signature: ReleaseSignatureFile;
  readonly keyFingerprint: string;
}

export type VerifyReleaseManifestResult =
  | VerifiedReleaseManifestResult
  | ReleaseVerificationFailure;

export interface VerifySignedReleaseManifestOptions {
  readonly manifestBytes: Uint8Array | string;
  readonly signatureBytes: Uint8Array | string;
  readonly currentReleaseSeq: number;
  readonly expectedVersion?: string;
  readonly expectedTag?: string;
  readonly publicKeyPem?: string;
  readonly publicKeyPath?: string;
  readonly readFileText?: (filePath: string) => Promise<string | null>;
}

function toBuffer(input: Uint8Array | string): Buffer {
  return typeof input === "string"
    ? Buffer.from(input, "utf8")
    : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
}

function decodeStrictUtf8(bytes: Buffer): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (err: unknown) {
    if (err instanceof TypeError) return null;
    throw err;
  }
}

export function hexDigestsEqual(aHex: string, bHex: string): boolean {
  const aBuf = Buffer.from(aHex, "hex");
  const bBuf = Buffer.from(bHex, "hex");
  return aBuf.length === bBuf.length && timingSafeEqual(aBuf, bBuf);
}

async function resolveVerificationPublicKey(
  options: VerifySignedReleaseManifestOptions,
): Promise<
  | { readonly ok: true; readonly key: LoadedReleasePublicKey }
  | ReleaseVerificationFailure
> {
  if (options.publicKeyPem !== undefined) {
    const parsed = parseEd25519PublicKeyPem(options.publicKeyPem);
    return parsed.ok
      ? { ok: true, key: parsed.key }
      : { ok: false, code: "PUBLIC_KEY_INVALID", message: parsed.reason };
  }
  const loaded = await loadPinnedReleasePublicKey({
    ...(options.publicKeyPath !== undefined
      ? { publicKeyPath: options.publicKeyPath }
      : {}),
    ...(options.readFileText !== undefined
      ? { readFileText: options.readFileText }
      : {}),
  });
  return loaded.ok
    ? { ok: true, key: loaded.key }
    : { ok: false, code: loaded.code, message: loaded.message };
}

function parseCanonicalManifest(
  rawBytes: Buffer,
):
  | { readonly ok: true; readonly manifest: ReleaseManifest; readonly text: string }
  | ReleaseVerificationFailure {
  const text = decodeStrictUtf8(rawBytes);
  if (text === null) {
    return {
      ok: false,
      code: "MANIFEST_INVALID",
      message: "Release manifest is not valid UTF-8.",
    };
  }
  let manifest: ReleaseManifest;
  try {
    manifest = parseJson(text, ReleaseManifestSchema);
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      code: "MANIFEST_INVALID",
      message: `Release manifest failed schema validation: ${detail}`,
    };
  }
  if (text !== serializeReleaseManifest(manifest)) {
    return {
      ok: false,
      code: "MANIFEST_NON_CANONICAL",
      message:
        "Release manifest bytes do not match canonical serialization; refusing unsigned formatting changes.",
    };
  }
  return { ok: true, manifest, text };
}

function parseSignatureEnvelope(
  rawBytes: Buffer,
):
  | { readonly ok: true; readonly signature: ReleaseSignatureFile }
  | ReleaseVerificationFailure {
  const text = decodeStrictUtf8(rawBytes);
  if (text === null) {
    return {
      ok: false,
      code: "SIGNATURE_INVALID",
      message: "Release signature file is not valid UTF-8.",
    };
  }
  try {
    return { ok: true, signature: parseJson(text, ReleaseSignatureFileSchema) };
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      code: "SIGNATURE_INVALID",
      message: `Release signature file failed schema validation: ${detail}`,
    };
  }
}

function verifyManifestMetadataConstraints(
  manifest: ReleaseManifest,
  options: VerifySignedReleaseManifestOptions,
): ReleaseVerificationFailure | null {
  if (
    options.expectedVersion !== undefined &&
    manifest.version !== options.expectedVersion
  ) {
    return {
      ok: false,
      code: "VERSION_MISMATCH",
      message: `Expected release version ${options.expectedVersion}, got ${manifest.version}.`,
    };
  }
  if (options.expectedTag !== undefined && manifest.tag !== options.expectedTag) {
    return {
      ok: false,
      code: "TAG_MISMATCH",
      message: `Expected release tag ${options.expectedTag}, got ${manifest.tag}.`,
    };
  }
  if (
    typeof options.currentReleaseSeq !== "number" ||
    !Number.isSafeInteger(options.currentReleaseSeq) ||
    options.currentReleaseSeq < 0 ||
    options.currentReleaseSeq > MAX_RELEASE_SEQ
  ) {
    return {
      ok: false,
      code: "SEQUENCE_REQUIRED",
      message:
        "currentReleaseSeq is required and must be a safe integer between 0 (fresh install) and MAX_RELEASE_SEQ; refusing to skip anti-rollback verification.",
    };
  }
  if (manifest.releaseSeq <= options.currentReleaseSeq) {
    return {
      ok: false,
      code: "SEQUENCE_ROLLBACK",
      message: `Refusing release sequence ${String(manifest.releaseSeq)} because installed sequence is already ${String(options.currentReleaseSeq)}.`,
      installedSeq: options.currentReleaseSeq,
      candidateSeq: manifest.releaseSeq,
    };
  }
  return null;
}

export async function verifySignedReleaseManifest(
  options: VerifySignedReleaseManifestOptions,
): Promise<VerifyReleaseManifestResult> {
  const keyResult = await resolveVerificationPublicKey(options);
  if (!keyResult.ok) return keyResult;

  const manifestBuf = toBuffer(options.manifestBytes);
  const parsedManifest = parseCanonicalManifest(manifestBuf);
  if (!parsedManifest.ok) return parsedManifest;

  const parsedSig = parseSignatureEnvelope(toBuffer(options.signatureBytes));
  if (!parsedSig.ok) return parsedSig;

  if (!hexDigestsEqual(parsedSig.signature.keyFingerprint, keyResult.key.fingerprintHex)) {
    return {
      ok: false,
      code: "KEY_FINGERPRINT_MISMATCH",
      message: "Signature key fingerprint does not match the pinned release public key.",
    };
  }
  const actualManifestSha256 = createHash("sha256").update(manifestBuf).digest("hex");
  if (!hexDigestsEqual(parsedSig.signature.manifestSha256, actualManifestSha256)) {
    return {
      ok: false,
      code: "MANIFEST_HASH_MISMATCH",
      message: "Signed manifest SHA-256 digest does not match the manifest bytes.",
    };
  }
  const payload = Buffer.from(
    buildReleaseSigningPayload(parsedManifest.text),
    "utf8",
  );
  const sigBytes = Buffer.from(parsedSig.signature.signatureBase64, "base64");
  if (!verify(null, payload, keyResult.key.keyObject, sigBytes)) {
    return {
      ok: false,
      code: "SIGNATURE_VERIFICATION_FAILED",
      message: "Ed25519 signature verification failed for the release manifest.",
    };
  }
  const constraintFailure = verifyManifestMetadataConstraints(
    parsedManifest.manifest,
    options,
  );
  if (constraintFailure !== null) return constraintFailure;

  return {
    ok: true,
    manifest: parsedManifest.manifest,
    signature: parsedSig.signature,
    keyFingerprint: keyResult.key.fingerprintHex,
  };
}
