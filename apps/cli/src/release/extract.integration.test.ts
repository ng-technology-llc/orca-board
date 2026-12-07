import { execFile } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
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
  extractVerifiedReleaseArchive,
} from "../index.ts";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

async function signArchiveForExtractTest(params: {
  readonly dir: string;
  readonly archivePath: string;
  readonly releaseSeq: number;
}) {
  const kp = generateKeyPairSync("ed25519");
  const publicKeyPath = join(params.dir, "release-signing.pub.pem");
  await writeFile(publicKeyPath, kp.publicKey.export({ type: "spki", format: "pem" }), "utf8");
  const archiveBytes = await readFile(params.archivePath);
  const archiveSha = createHash("sha256").update(archiveBytes).digest("hex");
  const manifest: ReleaseManifest = {
    schemaVersion: 1,
    version: "0.5.0",
    releaseSeq: params.releaseSeq,
    tag: "v0.5.0",
    commitSha: "a".repeat(40),
    publishedAt: "2026-12-07T09:00:00.000Z",
    nodeVersion: "26.13.1",
    artifacts: RELEASE_TARGETS.map((target) => ({
      target,
      filename: formatReleaseArchiveFilename("0.5.0", target),
      sha256: target === "linux-x64" ? archiveSha : "1".repeat(64),
      sizeBytes: target === "linux-x64" ? archiveBytes.length : 1024,
      nodeVersion: "26.13.1",
    })),
  };
  const manifestText = serializeReleaseManifest(manifest);
  const sigText = serializeReleaseSignatureFile({
    schemaVersion: 1,
    algorithm: "ed25519",
    keyFingerprint: computePublicKeyFingerprintHex(kp.publicKey),
    manifestSha256: createHash("sha256").update(manifestText, "utf8").digest("hex"),
    signatureBase64: sign(
      null,
      Buffer.from(buildReleaseSigningPayload(manifestText), "utf8"),
      kp.privateKey,
    ).toString("base64"),
    signedAt: "2026-12-07T09:01:00.000Z",
  });
  return { publicKeyPath, manifestText, sigText };
}

it("extractVerifiedReleaseArchive refuses duplicate release-metadata.json entries before extracting anything", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orca-cli-extract-dup-"));
  tempDirs.push(dir);
  const stageA = join(dir, "a");
  const stageB = join(dir, "b");
  const destDir = join(dir, "out");
  await mkdir(stageA, { recursive: true });
  await mkdir(stageB, { recursive: true });
  await writeFile(
    join(stageA, RELEASE_METADATA_FILENAME),
    JSON.stringify({
      schemaVersion: 1,
      version: "0.5.0",
      releaseSeq: 5,
      tag: "v0.5.0",
      commitSha: "a".repeat(40),
      target: "linux-x64",
      nodeVersion: "26.13.1",
      builtAt: "2026-12-07T09:00:00.000Z",
    }),
    "utf8",
  );
  await writeFile(
    join(stageB, RELEASE_METADATA_FILENAME),
    JSON.stringify({
      schemaVersion: 1,
      version: "0.5.0",
      releaseSeq: 1,
      tag: "v0.5.0",
      commitSha: "a".repeat(40),
      target: "linux-x64",
      nodeVersion: "26.13.1",
      builtAt: "2026-12-07T09:00:00.000Z",
    }),
    "utf8",
  );
  const tarPath = join(dir, "dup.tar");
  const archivePath = join(dir, formatReleaseArchiveFilename("0.5.0", "linux-x64"));
  await execFileAsync("tar", ["-cf", tarPath, "-C", stageA, "."]);
  await execFileAsync("tar", ["-rf", tarPath, "-C", stageB, RELEASE_METADATA_FILENAME]);
  await execFileAsync("gzip", ["-f", tarPath]);
  await execFileAsync("mv", [`${tarPath}.gz`, archivePath]);

  const signed = await signArchiveForExtractTest({ dir, archivePath, releaseSeq: 5 });
  const res = await extractVerifiedReleaseArchive({
    manifestBytes: signed.manifestText,
    signatureBytes: signed.sigText,
    currentReleaseSeq: 0,
    target: "linux-x64",
    archivePath,
    destDir,
    publicKeyPath: signed.publicKeyPath,
  });
  expect(res).toMatchObject({ ok: false, code: "ARCHIVE_UNSAFE_ENTRIES" });
  await expect(readdir(destDir)).rejects.toThrow();
});

it("extractVerifiedReleaseArchive extracts a clean signed archive and verifies embedded releaseSeq", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orca-cli-extract-ok-"));
  tempDirs.push(dir);
  const stage = join(dir, "stage");
  const destDir = join(dir, "out");
  await mkdir(stage, { recursive: true });
  await writeFile(
    join(stage, RELEASE_METADATA_FILENAME),
    JSON.stringify({
      schemaVersion: 1,
      version: "0.5.0",
      releaseSeq: 5,
      tag: "v0.5.0",
      commitSha: "a".repeat(40),
      target: "linux-x64",
      nodeVersion: "26.13.1",
      builtAt: "2026-12-07T09:00:00.000Z",
    }),
    "utf8",
  );
  const archivePath = join(dir, formatReleaseArchiveFilename("0.5.0", "linux-x64"));
  await execFileAsync("tar", ["-czf", archivePath, "-C", stage, "."]);

  const signed = await signArchiveForExtractTest({ dir, archivePath, releaseSeq: 5 });
  const res = await extractVerifiedReleaseArchive({
    manifestBytes: signed.manifestText,
    signatureBytes: signed.sigText,
    currentReleaseSeq: 4,
    target: "linux-x64",
    archivePath,
    destDir,
    publicKeyPath: signed.publicKeyPath,
  });
  expect(res).toMatchObject({
    ok: true,
    destDir,
    metadata: { version: "0.5.0", releaseSeq: 5, target: "linux-x64" },
  });
});
