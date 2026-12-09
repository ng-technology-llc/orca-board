import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, expect, it } from "vitest";
import {
  TarGzExtractError,
  cleanupExtractedDestination,
  encodeTarArchiveBuffer,
  extractTarGzToEmptyDir,
  inspectTarGzFile,
} from "../index.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

it("extractTarGzToEmptyDir extracts files, executable modes, and symlinks, and inspectTarGzFile verifies archive", async () => {
  const dir = await makeTempDir("orca-hr-tar-ok-");
  const archivePath = join(dir, "bundle.tar.gz");
  const destDir = join(dir, "out");
  const tarBytes = encodeTarArchiveBuffer([
    { path: "bin", kind: "directory" },
    { path: "bin/run", kind: "file", mode: 0o755, content: Buffer.from("#!/bin/sh\necho hi\n", "utf8") },
    { path: "data.txt", kind: "file", mode: 0o644, content: Buffer.from("hello", "utf8") },
    { path: "bin/data-link", kind: "symlink", linkTarget: "../data.txt" },
  ]);
  await writeFile(archivePath, gzipSync(tarBytes));

  const inspected = await inspectTarGzFile(archivePath);
  expect(inspected.ok).toBe(true);

  const extracted = await extractTarGzToEmptyDir(archivePath, destDir);
  expect(extracted).toEqual({ ok: true, createdDest: true });
  expect((await stat(join(destDir, "bin/run"))).mode & 0o111).toBe(0o111);
  expect(await readlink(join(destDir, "bin/data-link"))).toBe("../data.txt");
  expect(await readFile(join(destDir, "bin/data-link"), "utf8")).toBe("hello");

  await cleanupExtractedDestination(destDir, true);
  await expect(lstat(destDir)).rejects.toThrow();
});

it("extractTarGzToEmptyDir rejects non-empty or non-directory destination and inspectTarGzFile reports missing archive", async () => {
  const dir = await makeTempDir("orca-hr-tar-nonempty-");
  const archivePath = join(dir, "bundle.tar.gz");
  await writeFile(
    archivePath,
    gzipSync(encodeTarArchiveBuffer([{ path: "a.txt", kind: "file", content: Buffer.from("a", "utf8") }])),
  );

  const occupiedDir = join(dir, "occupied");
  await mkdir(occupiedDir);
  await writeFile(join(occupiedDir, "existing.txt"), "keep", "utf8");
  const occupiedRes = await extractTarGzToEmptyDir(archivePath, occupiedDir);
  expect(occupiedRes).toMatchObject({ ok: false, code: "EXTRACT_DEST_NOT_EMPTY" });
  expect(await readFile(join(occupiedDir, "existing.txt"), "utf8")).toBe("keep");

  const fileAsDest = join(dir, "file-dest");
  await writeFile(fileAsDest, "plain", "utf8");
  const fileDestRes = await extractTarGzToEmptyDir(archivePath, fileAsDest);
  expect(fileDestRes).toMatchObject({ ok: false, code: "EXTRACT_DEST_NOT_EMPTY" });

  const missingInspect = await inspectTarGzFile(join(dir, "missing.tar.gz"));
  expect(missingInspect).toMatchObject({ ok: false, code: "TAR_MALFORMED" });
});

it("extractTarGzToEmptyDir cleans up on unsafe entry and TarGzExtractError preserves code and tarCode", async () => {
  const dir = await makeTempDir("orca-hr-tar-unsafe-");
  const archivePath = join(dir, "dup.tar.gz");
  await writeFile(
    archivePath,
    gzipSync(
      encodeTarArchiveBuffer([
        { path: "bin/orca", kind: "file", content: Buffer.from("one", "utf8") },
        { path: "bin/ORCA", kind: "file", content: Buffer.from("two", "utf8") },
      ]),
    ),
  );

  const preExistingEmpty = join(dir, "empty");
  await mkdir(preExistingEmpty);
  const res = await extractTarGzToEmptyDir(archivePath, preExistingEmpty);
  expect(res).toMatchObject({
    ok: false,
    code: "ARCHIVE_UNSAFE_ENTRIES",
    tarCode: "TAR_DUPLICATE_ENTRY",
  });
  expect(await readdir(preExistingEmpty)).toEqual([]);

  const err = new TarGzExtractError("ARCHIVE_UNSAFE_ENTRIES", "unsafe archive", "TAR_DUPLICATE_ENTRY");
  expect(err.name).toBe("TarGzExtractError");
  expect(err.code).toBe("ARCHIVE_UNSAFE_ENTRIES");
  expect(err.tarCode).toBe("TAR_DUPLICATE_ENTRY");
});
