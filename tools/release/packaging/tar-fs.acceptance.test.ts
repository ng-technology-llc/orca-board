// #193 验收预写：第 3 条，发版工具那条路（发版打包冒烟、核对产物时解包）。开工前必须红。
// 入口用发版工具现有的 extractStrictTarGz(包路径, 目标目录)：现有 tar-fs.integration 测试也用它，合并后仍是发版工具的解包入口。
// 只看对外的结果：失败时带的错误码、报错里有没有不是中文的那份（错误码加英文；发版工具可以在外面再包一层中文提示）、
// 目标目录在失败后的样子。包是测试自己按规范 ustar 格式拼的，不依赖 tar 编码器放在哪个包里。
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, expect, it } from "vitest";
import { extractStrictTarGz } from "./tar-fs.ts";

const HAN = /\p{Script=Han}/u;
const BLOCK = 512;
const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

interface ArchiveEntry {
  readonly path: string;
  readonly type: "0" | "5";
  readonly mode: number;
  readonly data: Buffer;
}

function headerBlock(name: string, mode: number, size: number, typeflag: string): Buffer {
  const header = Buffer.alloc(BLOCK, 0);
  const fields: ReadonlyArray<readonly [number, string]> = [
    [0, name],
    [100, `${mode.toString(8).padStart(7, "0")}\0`],
    [108, "0000000\0"],
    [116, "0000000\0"],
    [124, `${size.toString(8).padStart(11, "0")}\0`],
    [136, "00000000000\0"],
    [148, "        "],
    [156, typeflag],
    [257, "ustar\0"],
    [263, "00"],
  ];
  for (const [offset, text] of fields) header.write(text, offset, "utf8");
  const checksum = header.reduce((acc, byte) => acc + byte, 0);
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, "utf8");
  return header;
}

function blockPadding(size: number): Buffer {
  const rest = size % BLOCK;
  return Buffer.alloc(rest === 0 ? 0 : BLOCK - rest, 0);
}

function longPathRecord(path: string): Buffer {
  const tail = ` path=${path}\n`;
  let total = Buffer.byteLength(tail) + 1;
  while (Buffer.byteLength(`${String(total)}${tail}`) !== total) total += 1;
  return Buffer.from(`${String(total)}${tail}`, "utf8");
}

function archiveBytes(entries: readonly ArchiveEntry[]): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    const needsPax = Buffer.byteLength(entry.path) > 100;
    if (needsPax) {
      const record = longPathRecord(entry.path);
      chunks.push(headerBlock("PaxHeader/entry", 0o644, record.length, "x"), record, blockPadding(record.length));
    }
    chunks.push(headerBlock(needsPax ? "pax-entry" : entry.path, entry.mode, entry.data.length, entry.type));
    chunks.push(entry.data, blockPadding(entry.data.length));
  }
  chunks.push(Buffer.alloc(BLOCK * 2, 0));
  return gzipSync(Buffer.concat(chunks));
}

const dirEntry = (path: string): ArchiveEntry => ({ path, type: "5", mode: 0o755, data: Buffer.alloc(0) });
const fileEntry = (path: string, data: Buffer, mode = 0o644): ArchiveEntry => ({ path, type: "0", mode, data });

// 大文件让解包分好几段落盘：出错时目标目录里已经写进了东西，「恢复」才有意义。
const WRITTEN_FIRST: readonly ArchiveEntry[] = [
  dirEntry("bin"),
  fileEntry("bin/orca", Buffer.from("#!/bin/sh\necho ok\n", "utf8"), 0o755),
  dirEntry("lib"),
  fileEntry("lib/payload.bin", Buffer.alloc(256 * 1024, 0x62)),
];
// 路径穿越：tar 安全规则拒收的条目。
const TRAVERSAL_ENTRY = fileEntry("lib/../../escape.txt", Buffer.from("x", "utf8"));
// 条目本身合规，但文件名一段超过 255 字节，落盘时操作系统报错（ENAMETOOLONG）。
const NAME_TOO_LONG_ENTRY = fileEntry(`lib/${"m".repeat(300)}.txt`, Buffer.from("x", "utf8"));

interface FailureLink {
  readonly code: string | undefined;
  readonly message: string;
}

// 把失败展开成一串：抛出的错误连同 cause 链，或返回的 { ok: false, code, message }。
function failureLinks(value: unknown): FailureLink[] {
  if (typeof value !== "object" || value === null) return [];
  const code = "code" in value && typeof value.code === "string" ? value.code : undefined;
  const message = "message" in value && typeof value.message === "string" ? value.message : "";
  const cause = "cause" in value ? value.cause : undefined;
  return [{ code, message }, ...failureLinks(cause)];
}

async function extractWithReleaseTool(entries: readonly ArchiveEntry[], prepareDest: (destDir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "orca-accept-release-extract-"));
  tempDirs.push(dir);
  const archivePath = join(dir, "bundle.tar.gz");
  await writeFile(archivePath, archiveBytes(entries));
  const destDir = join(dir, "dest");
  await prepareDest(destDir);
  const before = await treeSnapshot(destDir);
  const links = await extractStrictTarGz(archivePath, destDir).then(
    (returned: unknown) => (typeof returned === "object" && returned !== null && "ok" in returned && returned.ok === false ? failureLinks(returned) : []),
    (err: unknown) => failureLinks(err),
  );
  return { links, before, after: await treeSnapshot(destDir) };
}

function expectFailureCode(links: readonly FailureLink[], code: string): void {
  const carriesCode = (link: FailureLink): boolean => link.code === code || link.message.includes(code);
  expect(links.some(carriesCode), `expected failure code ${code}, got ${JSON.stringify(links)}`).toBe(true);
}

function expectNonChineseReport(links: readonly FailureLink[]): void {
  const english = links.filter((link) => link.message.length > 0 && !HAN.test(link.message));
  expect(english.length, `expected an error-code-plus-English report, got ${JSON.stringify(links)}`).toBeGreaterThan(0);
}

// 目录不存在记为 null；存在时记下每一项的相对路径和文件内容。
async function treeSnapshot(dir: string): Promise<readonly string[] | null> {
  const present = await lstat(dir).then(
    () => true,
    (err: unknown) => {
      if (err instanceof Error && "code" in err && err.code === "ENOENT") return false;
      throw err;
    },
  );
  if (!present) return null;
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const lines = await Promise.all(
    entries.map(async (entry) => {
      const rel = join(entry.parentPath, entry.name).slice(dir.length + 1);
      return entry.isFile() ? `${rel}=${await readFile(join(dir, rel), "utf8")}` : `${rel}/`;
    }),
  );
  return lines.sort();
}

const leaveAbsent = (): Promise<void> => Promise.resolve();
const makeEmpty = async (destDir: string): Promise<void> => {
  await mkdir(destDir);
};

it("criterion 3 (release tool path): destination already holding a file -> EXTRACT_DEST_NOT_EMPTY, existing content untouched, an English report is kept", async () => {
  const outcome = await extractWithReleaseTool(WRITTEN_FIRST, async (destDir) => {
    await mkdir(destDir);
    await writeFile(join(destDir, "keep-me.txt"), "owner data", "utf8");
  });
  expectFailureCode(outcome.links, "EXTRACT_DEST_NOT_EMPTY");
  expectNonChineseReport(outcome.links);
  expect(outcome.after).toEqual(["keep-me.txt=owner data"]);
});

it("criterion 3 (release tool path): unsafe entry after files were written -> ARCHIVE_UNSAFE_ENTRIES, absent destination stays absent, an English report is kept", async () => {
  const outcome = await extractWithReleaseTool([...WRITTEN_FIRST, TRAVERSAL_ENTRY], leaveAbsent);
  expectFailureCode(outcome.links, "ARCHIVE_UNSAFE_ENTRIES");
  expectNonChineseReport(outcome.links);
  expect(outcome.before).toBeNull();
  expect(outcome.after).toBeNull();
});

it("criterion 3 (release tool path): unsafe entry after files were written -> ARCHIVE_UNSAFE_ENTRIES, empty destination is left empty", async () => {
  const outcome = await extractWithReleaseTool([...WRITTEN_FIRST, TRAVERSAL_ENTRY], makeEmpty);
  expectFailureCode(outcome.links, "ARCHIVE_UNSAFE_ENTRIES");
  expect(outcome.before).toEqual([]);
  expect(outcome.after).toEqual([]);
});

it("criterion 3 (release tool path): disk write fails midway -> EXTRACT_FAILED, absent destination stays absent, an English report is kept", async () => {
  const outcome = await extractWithReleaseTool([...WRITTEN_FIRST, NAME_TOO_LONG_ENTRY], leaveAbsent);
  expectFailureCode(outcome.links, "EXTRACT_FAILED");
  expectNonChineseReport(outcome.links);
  expect(outcome.before).toBeNull();
  expect(outcome.after).toBeNull();
});

it("criterion 3 (release tool path): disk write fails midway -> EXTRACT_FAILED, empty destination is left empty", async () => {
  const outcome = await extractWithReleaseTool([...WRITTEN_FIRST, NAME_TOO_LONG_ENTRY], makeEmpty);
  expectFailureCode(outcome.links, "EXTRACT_FAILED");
  expect(outcome.before).toEqual([]);
  expect(outcome.after).toEqual([]);
});
