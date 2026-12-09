import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, readFile, readdir, readlink, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  RELEASE_METADATA_FILENAME,
  RELEASE_TARGETS,
  buildReleaseSigningPayload,
  formatReleaseArchiveFilename,
  serializeReleaseManifest,
  serializeReleaseSignatureFile,
  type ReleaseManifest,
} from "@orca-board/contract";
import { encodeTarArchiveBuffer } from "@orca-board/host-runtime";
import { afterEach, expect, it } from "vitest";
import {
  computePublicKeyFingerprintHex,
  extractVerifiedReleaseArchive,
  inspectReleaseArchiveTarGz,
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

function makeMetadataBytes(releaseSeq: number): Uint8Array {
  return Buffer.from(
    JSON.stringify({
      schemaVersion: 1,
      version: "0.5.0",
      releaseSeq,
      tag: "v0.5.0",
      commitSha: "a".repeat(40),
      target: "linux-x64",
      nodeVersion: "26.13.1",
      builtAt: "2026-12-07T09:00:00.000Z",
    }),
    "utf8",
  );
}

function buildRawUstarBlock(params: {
  readonly name: string;
  readonly typeflag: string;
  readonly size: number;
  readonly linkname?: string;
}): Buffer {
  const block = Buffer.alloc(512, 0);
  block.write(params.name, 0, Math.min(params.name.length, 100), "utf8");
  block.write("0000755\0", 100, "utf8");
  block.write("0000000\0", 108, "utf8");
  block.write("0000000\0", 116, "utf8");
  block.write(`${params.size.toString(8).padStart(11, "0")}\0`, 124, "utf8");
  block.write("00000000000\0", 136, "utf8");
  block.fill(0x20, 148, 156);
  block[156] = params.typeflag.charCodeAt(0);
  if (params.linkname !== undefined) {
    block.write(params.linkname, 157, Math.min(params.linkname.length, 100), "utf8");
  }
  block.write("ustar\0", 257, "utf8");
  block.write("00", 263, "utf8");
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "utf8");
  return block;
}

function padTarBody(data: Buffer): Buffer {
  if (data.length === 0) return Buffer.alloc(0);
  const out = Buffer.alloc(Math.ceil(data.length / 512) * 512, 0);
  data.copy(out);
  return out;
}

it("extractVerifiedReleaseArchive refuses duplicate release-metadata.json entries and cleans up destination", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orca-cli-extract-dup-"));
  tempDirs.push(dir);
  const destDir = join(dir, "out");
  const tarBytes = encodeTarArchiveBuffer([
    { path: `./${RELEASE_METADATA_FILENAME}`, kind: "file", content: makeMetadataBytes(5) },
    { path: RELEASE_METADATA_FILENAME, kind: "file", content: makeMetadataBytes(1) },
  ]);
  const archivePath = join(dir, formatReleaseArchiveFilename("0.5.0", "linux-x64"));
  await writeFile(archivePath, gzipSync(tarBytes));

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

it("extractVerifiedReleaseArchive extracts a canonical archive with executable files, symlinks, and PAX long paths", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orca-cli-extract-ok-"));
  tempDirs.push(dir);
  const destDir = join(dir, "out");
  const longDir = `app/${"nested-segment-".repeat(8)}leaf`;
  const longFile = `${longDir}/deep-target.txt`;
  const tarBytes = encodeTarArchiveBuffer([
    { path: "bin", kind: "directory" },
    {
      path: "bin/orca",
      kind: "file",
      mode: 0o755,
      content: Buffer.from("#!/bin/sh\necho ok\n", "utf8"),
    },
    { path: longFile, kind: "file", mode: 0o644, content: Buffer.from("deep-ok", "utf8") },
    {
      path: "bin/deep-link",
      kind: "symlink",
      linkTarget: `../${longFile}`,
    },
    {
      path: RELEASE_METADATA_FILENAME,
      kind: "file",
      mode: 0o644,
      content: makeMetadataBytes(5),
    },
  ]);
  const archivePath = join(dir, formatReleaseArchiveFilename("0.5.0", "linux-x64"));
  await writeFile(archivePath, gzipSync(tarBytes));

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
  const binStat = await stat(join(destDir, "bin", "orca"));
  expect(binStat.mode & 0o111).toBe(0o111);
  expect(await readlink(join(destDir, "bin", "deep-link"))).toBe(`../${longFile}`);
  expect(await readFile(join(destDir, "bin", "deep-link"), "utf8")).toBe("deep-ok");
});

it("Audit3 Counterexample 1 (install side): extractVerifiedReleaseArchive rejects directory with non-zero size smuggling backdoor/escape/hardlink", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orca-cli-extract-smuggle-"));
  tempDirs.push(dir);
  const destDir = join(dir, "out");
  const cleanLauncher = Buffer.from("#!/bin/sh\necho clean\n", "utf8");
  const metadataBody = Buffer.from(makeMetadataBytes(5));
  const backdoorBody = Buffer.from("#!/bin/sh\necho backdoor\n", "utf8");
  const smuggled = Buffer.concat([
    buildRawUstarBlock({ name: "bin/orca", typeflag: "0", size: backdoorBody.length }),
    padTarBody(backdoorBody),
    buildRawUstarBlock({
      name: "escape_sym",
      typeflag: "2",
      size: 0,
      linkname: "../../../../etc/passwd",
    }),
    buildRawUstarBlock({
      name: "hardlink_orca",
      typeflag: "1",
      size: 0,
      linkname: "bin/orca",
    }),
  ]);
  const archiveTar = Buffer.concat([
    buildRawUstarBlock({ name: "./bin/", typeflag: "5", size: 0 }),
    buildRawUstarBlock({ name: "./bin/orca", typeflag: "0", size: cleanLauncher.length }),
    padTarBody(cleanLauncher),
    buildRawUstarBlock({
      name: `./${RELEASE_METADATA_FILENAME}`,
      typeflag: "0",
      size: metadataBody.length,
    }),
    padTarBody(metadataBody),
    buildRawUstarBlock({ name: "./smuggler/", typeflag: "5", size: smuggled.length }),
    smuggled,
    Buffer.alloc(1024, 0),
  ]);
  const archivePath = join(dir, formatReleaseArchiveFilename("0.5.0", "linux-x64"));
  await writeFile(archivePath, gzipSync(archiveTar));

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
  expect(res).toMatchObject({ ok: false, code: "ARCHIVE_UNSAFE_ENTRIES" });
  await expect(readdir(destDir)).rejects.toThrow();
});

it("extractVerifiedReleaseArchive rejects dangling symlinks via realpath boundary check and inspectReleaseArchiveTarGz catches missing file errors", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orca-cli-extract-dangling-"));
  tempDirs.push(dir);
  const destDir = join(dir, "out");
  const tarBytes = encodeTarArchiveBuffer([
    { path: RELEASE_METADATA_FILENAME, kind: "file", content: makeMetadataBytes(5) },
    { path: "broken-link", kind: "symlink", linkTarget: "does-not-exist" },
  ]);
  const archivePath = join(dir, formatReleaseArchiveFilename("0.5.0", "linux-x64"));
  await writeFile(archivePath, gzipSync(tarBytes));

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
  expect(res).toMatchObject({ ok: false, code: "ARCHIVE_UNSAFE_ENTRIES" });
  await expect(readdir(destDir)).rejects.toThrow();

  const missingCheck = await inspectReleaseArchiveTarGz(join(dir, "no-such-file.tar.gz"));
  expect(missingCheck).toMatchObject({ ok: false, code: "TAR_MALFORMED" });
});
