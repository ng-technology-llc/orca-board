import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  RELEASE_TARGETS,
  buildReleaseSigningPayload,
  formatReleaseArchiveFilename,
  serializeReleaseManifest,
  serializeReleaseSignatureFile,
  type ReleaseManifest,
  type ReleaseSignatureFile,
} from "@orca-board/contract";
import { expect, it } from "vitest";
import {
  PINNED_RELEASE_PUBLIC_KEY_PATH,
  computePublicKeyFingerprintHex,
  loadPinnedReleasePublicKey,
  parseEd25519PublicKeyPem,
  verifySignedReleaseManifest,
} from "../index.ts";

function makeEphemeralKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });
  const fingerprintHex = computePublicKeyFingerprintHex(publicKey);
  return { publicKey, privateKey, publicKeyPem, fingerprintHex };
}

function makeManifest(releaseSeq = 2, version = "0.2.0"): ReleaseManifest {
  const nodeVersion = "26.13.1";
  return {
    schemaVersion: 1,
    version,
    releaseSeq,
    tag: `v${version}`,
    commitSha: "f".repeat(40),
    publishedAt: "2026-12-07T09:00:00.000Z",
    nodeVersion,
    artifacts: RELEASE_TARGETS.map((target, idx) => ({
      target,
      filename: formatReleaseArchiveFilename(version, target),
      sha256: String(idx + 2).repeat(64),
      sizeBytes: 2048 + idx,
      nodeVersion,
    })),
  };
}

function signManifestForTest(
  manifest: ReleaseManifest,
  kp: ReturnType<typeof makeEphemeralKeyPair>,
): {
  readonly manifestText: string;
  readonly sigText: string;
  readonly sigObj: ReleaseSignatureFile;
} {
  const manifestText = serializeReleaseManifest(manifest);
  const manifestSha256 = createHash("sha256")
    .update(manifestText, "utf8")
    .digest("hex");
  const payload = Buffer.from(buildReleaseSigningPayload(manifestText), "utf8");
  const rawSig = sign(null, payload, kp.privateKey);
  const sigObj: ReleaseSignatureFile = {
    schemaVersion: 1,
    algorithm: "ed25519",
    keyFingerprint: kp.fingerprintHex,
    manifestSha256,
    signatureBase64: rawSig.toString("base64"),
    signedAt: "2026-12-07T09:01:00.000Z",
  };
  return {
    manifestText,
    sigText: serializeReleaseSignatureFile(sigObj),
    sigObj,
  };
}

it("refuses verification and key loading when the pinned public key file is missing", async () => {
  const loaded = await loadPinnedReleasePublicKey({
    readFileText: () => Promise.resolve(null),
  });
  expect(loaded).toMatchObject({
    ok: false,
    code: "PUBLIC_KEY_MISSING",
    expectedPath: PINNED_RELEASE_PUBLIC_KEY_PATH,
  });

  const kp = makeEphemeralKeyPair();
  const signed = signManifestForTest(makeManifest(1, "0.1.0"), kp);
  const verified = await verifySignedReleaseManifest({
    manifestBytes: signed.manifestText,
    signatureBytes: signed.sigText,
    currentReleaseSeq: 0,
    readFileText: () => Promise.resolve(null),
  });
  expect(verified).toMatchObject({
    ok: false,
    code: "PUBLIC_KEY_MISSING",
  });
});

it("rejects non-Ed25519 keys such as ECDSA P-256", () => {
  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const ecPem = ec.publicKey.export({ type: "spki", format: "pem" });
  expect(parseEd25519PublicKeyPem(ecPem)).toMatchObject({ ok: false });
});

it("verifies a valid Ed25519 signed manifest and enforces monotonic sequence checks", async () => {
  const kp = makeEphemeralKeyPair();
  const signed = signManifestForTest(makeManifest(3, "0.3.0"), kp);

  const okFresh = await verifySignedReleaseManifest({
    manifestBytes: signed.manifestText,
    signatureBytes: signed.sigText,
    publicKeyPem: kp.publicKeyPem,
    currentReleaseSeq: 0,
    expectedVersion: "0.3.0",
    expectedTag: "v0.3.0",
  });
  expect(okFresh).toMatchObject({
    ok: true,
    keyFingerprint: kp.fingerprintHex,
    manifest: { releaseSeq: 3, version: "0.3.0" },
  });

  const sameSeq = await verifySignedReleaseManifest({
    manifestBytes: signed.manifestText,
    signatureBytes: signed.sigText,
    publicKeyPem: kp.publicKeyPem,
    currentReleaseSeq: 3,
  });
  expect(sameSeq).toMatchObject({
    ok: false,
    code: "SEQUENCE_ROLLBACK",
    installedSeq: 3,
    candidateSeq: 3,
  });

  const downgrade = await verifySignedReleaseManifest({
    manifestBytes: signed.manifestText,
    signatureBytes: signed.sigText,
    publicKeyPem: kp.publicKeyPem,
    currentReleaseSeq: 5,
  });
  expect(downgrade).toMatchObject({
    ok: false,
    code: "SEQUENCE_ROLLBACK",
    installedSeq: 5,
    candidateSeq: 3,
  });

  const invalidSeq = await verifySignedReleaseManifest({
    manifestBytes: signed.manifestText,
    signatureBytes: signed.sigText,
    publicKeyPem: kp.publicKeyPem,
    currentReleaseSeq: Number.NaN,
  });
  expect(invalidSeq).toMatchObject({
    ok: false,
    code: "SEQUENCE_REQUIRED",
  });
});

it("rejects tampered manifests, tampered signatures, wrong keys, and non-canonical formatting", async () => {
  const kp = makeEphemeralKeyPair();
  const otherKp = makeEphemeralKeyPair();
  const manifest = makeManifest(2, "0.2.0");
  const signed = signManifestForTest(manifest, kp);

  expect(
    await verifySignedReleaseManifest({
      manifestBytes: signed.manifestText,
      signatureBytes: signed.sigText,
      currentReleaseSeq: 0,
      publicKeyPem: otherKp.publicKeyPem,
    }),
  ).toMatchObject({ ok: false, code: "KEY_FINGERPRINT_MISMATCH" });

  expect(
    await verifySignedReleaseManifest({
      manifestBytes: serializeReleaseManifest({ ...manifest, releaseSeq: 99 }),
      signatureBytes: signed.sigText,
      currentReleaseSeq: 0,
      publicKeyPem: kp.publicKeyPem,
    }),
  ).toMatchObject({ ok: false, code: "MANIFEST_HASH_MISMATCH" });

  const forgedSigBytes = Buffer.from(signed.sigObj.signatureBase64, "base64");
  forgedSigBytes[0] = (forgedSigBytes[0] ?? 0) ^ 0xff;
  const forgedSigText = serializeReleaseSignatureFile({
    ...signed.sigObj,
    signatureBase64: forgedSigBytes.toString("base64"),
  });
  expect(
    await verifySignedReleaseManifest({
      manifestBytes: signed.manifestText,
      signatureBytes: forgedSigText,
      currentReleaseSeq: 0,
      publicKeyPem: kp.publicKeyPem,
    }),
  ).toMatchObject({ ok: false, code: "SIGNATURE_VERIFICATION_FAILED" });

  expect(
    await verifySignedReleaseManifest({
      manifestBytes: JSON.stringify(manifest),
      signatureBytes: signed.sigText,
      currentReleaseSeq: 0,
      publicKeyPem: kp.publicKeyPem,
    }),
  ).toMatchObject({ ok: false, code: "MANIFEST_NON_CANONICAL" });
});
