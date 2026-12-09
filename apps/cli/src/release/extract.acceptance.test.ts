// #193 验收预写：第 3 条，命令工具那条路（装新版时解包）。主干上已经这样，开工前是绿的，防回退。
// 只看命令工具对外的结果：返回的错误码、报错文字、目标目录在失败后的样子。包是测试自己按规范 ustar 格式拼的，
// 不依赖 tar 编码器放在哪个包里。
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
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
import { afterEach, expect, it } from "vitest";
import { computePublicKeyFingerprintHex, extractVerifiedReleaseArchive } from "../index.ts";

const HAN = /\p{Script=Han}/u;
const BLOCK = 512;
const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

interface FixtureEntry {
  readonly path: string;
  readonly kind: "file" | "directory";
  readonly mode?: number;
  readonly body?: Buffer;
}

function ustarHeader(name: string, mode: number, size: number, typeflag: string): Buffer {
  const block = Buffer.alloc(BLOCK, 0);
  block.write(name, 0, "utf8");
  block.write(`${mode.toString(8).padStart(7, "0")}\0`, 100, "ascii");
  block.write("0000000\0", 108, "ascii");
  block.write("0000000\0", 116, "ascii");
  block.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  block.write("00000000000\0", 136, "ascii");
  block.fill(0x20, 148, 156);
  block.write(typeflag, 156, "ascii");
  block.write("ustar\0", 257, "ascii");
  block.write("00", 263, "ascii");
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return block;
}

function padToBlock(length: number): Buffer {
  return Buffer.alloc((BLOCK - (length % BLOCK)) % BLOCK, 0);
}

function paxPathRecord(path: string): Buffer {
  const suffix = ` path=${path}\n`;
  let length = Buffer.byteLength(suffix) + 1;
  while (Buffer.byteLength(`${String(length)}${suffix}`) !== length) length += 1;
  return Buffer.from(`${String(length)}${suffix}`, "utf8");
}

function encodeEntry(entry: FixtureEntry): Buffer[] {
  const body = entry.body ?? Buffer.alloc(0);
  const typeflag = entry.kind === "file" ? "0" : "5";
  const mode = entry.mode ?? (entry.kind === "file" ? 0o644 : 0o755);
  const parts: Buffer[] = [];
  let name = entry.path;
  if (Buffer.byteLength(entry.path) > 100) {
    const pax = paxPathRecord(entry.path);
    parts.push(ustarHeader("PaxHeader/entry", 0o644, pax.length, "x"), pax, padToBlock(pax.length));
    name = "pax-entry";
  }
  parts.push(ustarHeader(name, mode, body.length, typeflag), body, padToBlock(body.length));
  return parts;
}

function gzipTar(entries: readonly FixtureEntry[]): Buffer {
  return gzipSync(Buffer.concat([...entries.flatMap(encodeEntry), Buffer.alloc(BLOCK * 2, 0)]));
}

// 大文件让解包分好几段落盘：出错时目标目录里已经写进了东西，「恢复」才有意义。
const ENTRIES_WRITTEN_BEFORE_FAILURE: readonly FixtureEntry[] = [
  { path: "bin", kind: "directory" },
  { path: "bin/orca", kind: "file", mode: 0o755, body: Buffer.from("#!/bin/sh\necho ok\n", "utf8") },
  { path: "lib", kind: "directory" },
  { path: "lib/payload.bin", kind: "file", body: Buffer.alloc(256 * 1024, 0x61) },
];
// 路径穿越：tar 安全规则拒收的条目。
const UNSAFE_ENTRY: FixtureEntry = { path: "lib/../../escape.txt", kind: "file", body: Buffer.from("x", "utf8") };
// 条目本身合规，但文件名一段超过 255 字节，落盘时操作系统报错（ENAMETOOLONG）。
const UNWRITABLE_ENTRY: FixtureEntry = { path: `lib/${"n".repeat(300)}.txt`, kind: "file", body: Buffer.from("x", "utf8") };

function metadataBody(): Buffer {
  return Buffer.from(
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
}

async function signedArchive(dir: string, entries: readonly FixtureEntry[]) {
  const archivePath = join(dir, formatReleaseArchiveFilename("0.5.0", "linux-x64"));
  const archiveBytes = gzipTar(entries);
  await writeFile(archivePath, archiveBytes);
  const keys = generateKeyPairSync("ed25519");
  const publicKeyPath = join(dir, "release-signing.pub.pem");
  await writeFile(publicKeyPath, keys.publicKey.export({ type: "spki", format: "pem" }), "utf8");
  const manifest: ReleaseManifest = {
    schemaVersion: 1,
    version: "0.5.0",
    releaseSeq: 5,
    tag: "v0.5.0",
    commitSha: "a".repeat(40),
    publishedAt: "2026-12-07T09:00:00.000Z",
    nodeVersion: "26.13.1",
    artifacts: RELEASE_TARGETS.map((target) => ({
      target,
      filename: formatReleaseArchiveFilename("0.5.0", target),
      sha256: target === "linux-x64" ? createHash("sha256").update(archiveBytes).digest("hex") : "1".repeat(64),
      sizeBytes: target === "linux-x64" ? archiveBytes.length : 1024,
      nodeVersion: "26.13.1",
    })),
  };
  const manifestText = serializeReleaseManifest(manifest);
  const signatureText = serializeReleaseSignatureFile({
    schemaVersion: 1,
    algorithm: "ed25519",
    keyFingerprint: computePublicKeyFingerprintHex(keys.publicKey),
    manifestSha256: createHash("sha256").update(manifestText, "utf8").digest("hex"),
    signatureBase64: sign(null, Buffer.from(buildReleaseSigningPayload(manifestText), "utf8"), keys.privateKey).toString("base64"),
    signedAt: "2026-12-07T09:01:00.000Z",
  });
  return { archivePath, publicKeyPath, manifestText, signatureText };
}

async function extractWithCli(entries: readonly FixtureEntry[], prepareDest: (destDir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "orca-accept-cli-extract-"));
  tempDirs.push(dir);
  const destDir = join(dir, "dest");
  await prepareDest(destDir);
  const before = await snapshotTree(destDir);
  const signed = await signedArchive(dir, entries);
  const result = await extractVerifiedReleaseArchive({
    manifestBytes: signed.manifestText,
    signatureBytes: signed.signatureText,
    currentReleaseSeq: 4,
    target: "linux-x64",
    archivePath: signed.archivePath,
    destDir,
    publicKeyPath: signed.publicKeyPath,
  });
  return { result, before, after: await snapshotTree(destDir) };
}

// 目录不存在记为 null；存在时记下每一项的相对路径和文件内容。
async function snapshotTree(dir: string): Promise<readonly string[] | null> {
  const exists = await lstat(dir).then(
    () => true,
    (err: unknown) => {
      if (err instanceof Error && "code" in err && err.code === "ENOENT") return false;
      throw err;
    },
  );
  if (!exists) return null;
  const items = await readdir(dir, { recursive: true, withFileTypes: true });
  const described = await Promise.all(
    items.map(async (item) => {
      const rel = join(item.parentPath, item.name).slice(dir.length + 1);
      return item.isFile() ? `${rel}=${await readFile(join(dir, rel), "utf8")}` : `${rel}/`;
    }),
  );
  return described.sort();
}

const destAbsent = (): Promise<void> => Promise.resolve();
const destEmpty = async (destDir: string): Promise<void> => {
  await mkdir(destDir);
};

it("criterion 3 (command tool path): destination already holding a file -> EXTRACT_DEST_NOT_EMPTY, existing content untouched, message not Chinese", async () => {
  const outcome = await extractWithCli(
    [...ENTRIES_WRITTEN_BEFORE_FAILURE, { path: RELEASE_METADATA_FILENAME, kind: "file", body: metadataBody() }],
    async (destDir) => {
      await mkdir(destDir);
      await writeFile(join(destDir, "keep-me.txt"), "owner data", "utf8");
    },
  );
  expect(outcome.result).toMatchObject({ ok: false, code: "EXTRACT_DEST_NOT_EMPTY" });
  expect("message" in outcome.result ? outcome.result.message : "").not.toBe("");
  expect("message" in outcome.result ? outcome.result.message : "").not.toMatch(HAN);
  expect(outcome.after).toEqual(["keep-me.txt=owner data"]);
});

it("criterion 3 (command tool path): unsafe entry after files were written -> ARCHIVE_UNSAFE_ENTRIES, absent destination stays absent, message not Chinese", async () => {
  const outcome = await extractWithCli([...ENTRIES_WRITTEN_BEFORE_FAILURE, UNSAFE_ENTRY], destAbsent);
  expect(outcome.result).toMatchObject({ ok: false, code: "ARCHIVE_UNSAFE_ENTRIES" });
  expect("message" in outcome.result ? outcome.result.message : "").not.toMatch(HAN);
  expect(outcome.before).toBeNull();
  expect(outcome.after).toBeNull();
});

it("criterion 3 (command tool path): unsafe entry after files were written -> ARCHIVE_UNSAFE_ENTRIES, empty destination is left empty", async () => {
  const outcome = await extractWithCli([...ENTRIES_WRITTEN_BEFORE_FAILURE, UNSAFE_ENTRY], destEmpty);
  expect(outcome.result).toMatchObject({ ok: false, code: "ARCHIVE_UNSAFE_ENTRIES" });
  expect(outcome.before).toEqual([]);
  expect(outcome.after).toEqual([]);
});

it("criterion 3 (command tool path): disk write fails midway -> EXTRACT_FAILED, absent destination stays absent, message not Chinese", async () => {
  const outcome = await extractWithCli([...ENTRIES_WRITTEN_BEFORE_FAILURE, UNWRITABLE_ENTRY], destAbsent);
  expect(outcome.result).toMatchObject({ ok: false, code: "EXTRACT_FAILED" });
  expect("message" in outcome.result ? outcome.result.message : "").not.toMatch(HAN);
  expect(outcome.before).toBeNull();
  expect(outcome.after).toBeNull();
});

it("criterion 3 (command tool path): disk write fails midway -> EXTRACT_FAILED, empty destination is left empty", async () => {
  const outcome = await extractWithCli([...ENTRIES_WRITTEN_BEFORE_FAILURE, UNWRITABLE_ENTRY], destEmpty);
  expect(outcome.result).toMatchObject({ ok: false, code: "EXTRACT_FAILED" });
  expect(outcome.before).toEqual([]);
  expect(outcome.after).toEqual([]);
});
