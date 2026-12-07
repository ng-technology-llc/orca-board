import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  RELEASE_METADATA_FILENAME,
  RELEASE_TARGETS,
  buildReleaseSigningPayload,
  formatReleaseArchiveFilename,
  serializeReleaseManifest,
  serializeReleaseSignatureFile,
  type ReleaseManifest,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import {
  computePublicKeyFingerprintHex,
  loadPinnedReleasePublicKey,
  readInstalledReleaseMetadata,
  verifySignedReleaseArtifact,
} from "../index.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

async function createSignedArtifactFixture(dir: string) {
  const kp = generateKeyPairSync("ed25519");
  const publicKeyPem = kp.publicKey.export({ type: "spki", format: "pem" });
  const publicKeyPath = join(dir, "release-signing.pub.pem");
  await writeFile(publicKeyPath, publicKeyPem, "utf8");

  const archiveBytes = Buffer.from("fake-release-tarball-bytes-for-testing", "utf8");
  const archiveSha256 = createHash("sha256").update(archiveBytes).digest("hex");
  const archivePath = join(dir, formatReleaseArchiveFilename("0.1.0", "linux-x64"));
  await writeFile(archivePath, archiveBytes);

  const manifest: ReleaseManifest = {
    schemaVersion: 1,
    version: "0.1.0",
    releaseSeq: 1,
    tag: "v0.1.0",
    commitSha: "a".repeat(40),
    publishedAt: "2026-12-07T10:00:00.000Z",
    nodeVersion: "26.13.1",
    artifacts: RELEASE_TARGETS.map((target) => ({
      target,
      filename: formatReleaseArchiveFilename("0.1.0", target),
      sha256: target === "linux-x64" ? archiveSha256 : "1".repeat(64),
      sizeBytes: target === "linux-x64" ? archiveBytes.length : 1024,
      nodeVersion: "26.13.1",
    })),
  };
  const manifestText = serializeReleaseManifest(manifest);
  const manifestSha256 = createHash("sha256").update(manifestText, "utf8").digest("hex");
  const sigText = serializeReleaseSignatureFile({
    schemaVersion: 1,
    algorithm: "ed25519",
    keyFingerprint: computePublicKeyFingerprintHex(kp.publicKey),
    manifestSha256,
    signatureBase64: sign(
      null,
      Buffer.from(buildReleaseSigningPayload(manifestText), "utf8"),
      kp.privateKey,
    ).toString("base64"),
    signedAt: "2026-12-07T10:01:00.000Z",
  });
  return { publicKeyPath, archiveBytes, archiveSha256, archivePath, manifestText, sigText };
}

it("refuses missing or invalid pinned public key files on disk", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orca-release-key-"));
  tempDirs.push(dir);

  expect(
    await loadPinnedReleasePublicKey({
      publicKeyPath: join(dir, "missing.pub.pem"),
    }),
  ).toMatchObject({ ok: false, code: "PUBLIC_KEY_MISSING" });

  const brokenPath = join(dir, "broken.pub.pem");
  await writeFile(brokenPath, "not-a-valid-pem\n", "utf8");
  expect(
    await loadPinnedReleasePublicKey({ publicKeyPath: brokenPath }),
  ).toMatchObject({ ok: false, code: "PUBLIC_KEY_INVALID" });
});

it("verifies signed artifact SHA-256 and byte size on disk, and rejects corrupted archives", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orca-release-verify-"));
  tempDirs.push(dir);
  const fixture = await createSignedArtifactFixture(dir);

  expect(
    await verifySignedReleaseArtifact({
      manifestBytes: fixture.manifestText,
      signatureBytes: fixture.sigText,
      target: "linux-x64",
      archivePath: fixture.archivePath,
      publicKeyPath: fixture.publicKeyPath,
      currentReleaseSeq: 0,
    }),
  ).toMatchObject({
    ok: true,
    artifact: {
      sha256: fixture.archiveSha256,
      sizeBytes: fixture.archiveBytes.length,
    },
  });

  const badBytes = Buffer.from(fixture.archiveBytes);
  badBytes[0] = (badBytes[0] ?? 0) ^ 0xff;
  await writeFile(fixture.archivePath, badBytes);
  expect(
    await verifySignedReleaseArtifact({
      manifestBytes: fixture.manifestText,
      signatureBytes: fixture.sigText,
      target: "linux-x64",
      archivePath: fixture.archivePath,
      publicKeyPath: fixture.publicKeyPath,
      currentReleaseSeq: 0,
    }),
  ).toMatchObject({ ok: false, code: "ARTIFACT_SHA256_MISMATCH" });

  await writeFile(fixture.archivePath, Buffer.concat([fixture.archiveBytes, Buffer.from("x")]));
  expect(
    await verifySignedReleaseArtifact({
      manifestBytes: fixture.manifestText,
      signatureBytes: fixture.sigText,
      target: "linux-x64",
      archivePath: fixture.archivePath,
      publicKeyPath: fixture.publicKeyPath,
      currentReleaseSeq: 0,
    }),
  ).toMatchObject({ ok: false, code: "ARTIFACT_SIZE_MISMATCH" });
});

it("reads and validates installed release-metadata.json", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orca-release-meta-"));
  tempDirs.push(dir);

  expect(await readInstalledReleaseMetadata(dir)).toMatchObject({
    ok: false,
    code: "METADATA_MISSING",
  });

  await writeFile(
    join(dir, RELEASE_METADATA_FILENAME),
    JSON.stringify({
      schemaVersion: 1,
      version: "0.1.0",
      releaseSeq: 1,
      tag: "v0.1.0",
      commitSha: "b".repeat(40),
      target: "linux-x64",
      nodeVersion: "26.13.1",
      builtAt: "2026-12-07T10:00:00.000Z",
    }),
    "utf8",
  );
  expect(await readInstalledReleaseMetadata(dir)).toMatchObject({
    ok: true,
    metadata: { version: "0.1.0", releaseSeq: 1, target: "linux-x64" },
  });
});
