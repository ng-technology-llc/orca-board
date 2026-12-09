import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { computeFileSha256AndSize } from "../index.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

it("computeFileSha256AndSize computes SHA-256 and byte length for empty and multi-chunk files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orca-hr-file-hash-"));
  tempDirs.push(dir);

  const emptyPath = join(dir, "empty.bin");
  await writeFile(emptyPath, Buffer.alloc(0));
  expect(await computeFileSha256AndSize(emptyPath)).toEqual({
    sha256: createHash("sha256").update(Buffer.alloc(0)).digest("hex"),
    sizeBytes: 0,
  });

  const payload = Buffer.alloc(200 * 1024, 0x4b);
  const largePath = join(dir, "large.bin");
  await writeFile(largePath, payload);
  expect(await computeFileSha256AndSize(largePath)).toEqual({
    sha256: createHash("sha256").update(payload).digest("hex"),
    sizeBytes: payload.length,
  });
});

it("computeFileSha256AndSize rejects when the target file does not exist", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orca-hr-file-hash-missing-"));
  tempDirs.push(dir);
  await expect(computeFileSha256AndSize(join(dir, "missing.bin"))).rejects.toThrow();
});
