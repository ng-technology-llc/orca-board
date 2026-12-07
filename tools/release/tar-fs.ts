import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, readlink, realpath, symlink } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import {
  TarExtractError,
  createTarEntryInspector,
  createTarExtractSink,
  encodeTarEndOfArchive,
  encodeTarEntryHeader,
  encodeTarPadding,
  type TarExtractFileHandle,
  type TarExtractFs,
} from "@orca-board/contract";

const SMALL_FILE_READ_LIMIT = 256 * 1024;
const TAR_BATCH_FLUSH_BYTES = 64 * 1024;

export interface CollectedTarTreeEntry {
  readonly fullPath: string;
  readonly normalizedPath: string;
  readonly kind: "file" | "directory" | "symlink";
  readonly size: number;
  readonly mode: number;
  readonly linkTarget?: string;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

async function collectSortedEntries(
  rootDir: string,
  currentDir: string,
  prefix: string,
  out: CollectedTarTreeEntry[],
): Promise<void> {
  const names = (await readdir(currentDir)).sort(compareCodeUnits);
  for (const name of names) {
    const fullPath = join(currentDir, name);
    const rel = relative(rootDir, fullPath).replaceAll("\\", "/");
    const normalizedPath = prefix.length > 0 ? `${prefix}/${rel}` : rel;
    const st = await lstat(fullPath);
    if (st.isDirectory()) {
      out.push({ fullPath, normalizedPath, kind: "directory", size: 0, mode: 0o755 });
      await collectSortedEntries(rootDir, fullPath, prefix, out);
      continue;
    }
    if (st.isSymbolicLink()) {
      out.push({
        fullPath,
        normalizedPath,
        kind: "symlink",
        size: 0,
        mode: 0o777,
        linkTarget: await readlink(fullPath),
      });
      continue;
    }
    if (st.isFile()) {
      out.push({
        fullPath,
        normalizedPath,
        kind: "file",
        size: st.size,
        mode: (st.mode & 0o111) !== 0 ? 0o755 : 0o644,
      });
      continue;
    }
    throw new Error(`打包目录包含不支持的文件类型：${normalizedPath}`);
  }
}

export async function collectDirectoryTarEntries(
  sourceDir: string,
  prefix = "",
): Promise<readonly CollectedTarTreeEntry[]> {
  const out: CollectedTarTreeEntry[] = [];
  if (prefix.length > 0) {
    out.push({
      fullPath: sourceDir,
      normalizedPath: prefix,
      kind: "directory",
      size: 0,
      mode: 0o755,
    });
  }
  await collectSortedEntries(sourceDir, sourceDir, prefix, out);
  return out;
}

async function* streamLargeFileBody(entry: CollectedTarTreeEntry): AsyncGenerator<Uint8Array> {
  let written = 0;
  for await (const rawChunk of createReadStream(entry.fullPath)) {
    const bytes =
      rawChunk instanceof Uint8Array
        ? rawChunk
        : Buffer.from(String(rawChunk), "utf8");
    written += bytes.length;
    yield bytes;
  }
  if (written !== entry.size) {
    throw new Error(
      `打包文件 ${entry.normalizedPath} 长度变化（期望 ${String(entry.size)}，实际 ${String(written)}）。`,
    );
  }
}

async function readSmallFileChecked(entry: CollectedTarTreeEntry): Promise<Uint8Array> {
  const body = await readFile(entry.fullPath);
  if (body.length !== entry.size) {
    throw new Error(
      `打包文件 ${entry.normalizedPath} 长度变化（期望 ${String(entry.size)}，实际 ${String(body.length)}）。`,
    );
  }
  return body;
}

function createTarChunkBatcher() {
  let chunks: Uint8Array[] = [];
  let totalBytes = 0;
  return {
    push(chunk: Uint8Array): Uint8Array | null {
      if (chunk.length === 0) return null;
      chunks.push(chunk);
      totalBytes += chunk.length;
      if (totalBytes < TAR_BATCH_FLUSH_BYTES) return null;
      const merged = Buffer.concat(chunks, totalBytes);
      chunks = [];
      totalBytes = 0;
      return merged;
    },
    flush(): Uint8Array | null {
      if (totalBytes === 0) return null;
      const merged = Buffer.concat(chunks, totalBytes);
      chunks = [];
      totalBytes = 0;
      return merged;
    },
  };
}

async function* yieldEntryFileBody(
  batcher: ReturnType<typeof createTarChunkBatcher>,
  entry: CollectedTarTreeEntry,
): AsyncGenerator<Uint8Array> {
  if (entry.size <= SMALL_FILE_READ_LIMIT) {
    const bodyOut = batcher.push(await readSmallFileChecked(entry));
    if (bodyOut !== null) yield bodyOut;
  } else {
    const pending = batcher.flush();
    if (pending !== null) yield pending;
    yield* streamLargeFileBody(entry);
  }
  const padOut = batcher.push(encodeTarPadding(entry.size));
  if (padOut !== null) yield padOut;
}

async function* generateCanonicalTarStream(
  entries: readonly CollectedTarTreeEntry[],
): AsyncGenerator<Uint8Array> {
  const batcher = createTarChunkBatcher();
  for (const entry of entries) {
    const headerOut = batcher.push(
      encodeTarEntryHeader({
        normalizedPath: entry.normalizedPath,
        kind: entry.kind,
        size: entry.size,
        mode: entry.mode,
        ...(entry.linkTarget !== undefined ? { linkTarget: entry.linkTarget } : {}),
      }),
    );
    if (headerOut !== null) yield headerOut;
    if (entry.kind === "file" && entry.size > 0) {
      yield* yieldEntryFileBody(batcher, entry);
    }
  }
  const tailOut = batcher.push(encodeTarEndOfArchive());
  if (tailOut !== null) yield tailOut;
  const remaining = batcher.flush();
  if (remaining !== null) yield remaining;
}

export async function packEntriesToStrictTarGz(
  entries: readonly CollectedTarTreeEntry[],
  archivePath: string,
): Promise<void> {
  const sorted = [...entries].sort((a, b) =>
    compareCodeUnits(a.normalizedPath, b.normalizedPath),
  );
  await mkdir(dirname(archivePath), { recursive: true });
  await pipeline(
    Readable.from(generateCanonicalTarStream(sorted)),
    createGzip(),
    createWriteStream(archivePath),
  );
}

export async function packDirectoryToStrictTarGz(
  sourceDir: string,
  archivePath: string,
): Promise<void> {
  const entries = await collectDirectoryTarEntries(sourceDir);
  await packEntriesToStrictTarGz(entries, archivePath);
}

function chunkToBytes(rawChunk: unknown, enc: BufferEncoding): Uint8Array {
  return rawChunk instanceof Uint8Array
    ? rawChunk
    : Buffer.from(String(rawChunk), enc);
}

export async function inspectStrictTarGzOrThrow(archivePath: string): Promise<void> {
  const inspector = createTarEntryInspector();
  await pipeline(
    createReadStream(archivePath),
    createGunzip(),
    new Writable({
      write(rawChunk, enc, done) {
        inspector.push(chunkToBytes(rawChunk, enc));
        done();
      },
    }),
  );
  const result = inspector.finish();
  if (!result.ok) {
    throw new Error(
      `归档 ${archivePath} 未通过严格 tar 规范检查（${result.code}）：${result.message}`,
    );
  }
}

function makeToolExtractFs(destDir: string): TarExtractFs {
  const createdDirs = new Set<string>([destDir]);
  const resolveEntry = (relPath: string): string =>
    relPath === "." ? destDir : join(destDir, relPath);
  const ensureOnce = async (dirPath: string): Promise<void> => {
    if (createdDirs.has(dirPath)) return;
    await mkdir(dirPath, { recursive: true, mode: 0o755 });
    createdDirs.add(dirPath);
  };
  return {
    ensureDir: (relPath) => ensureOnce(resolveEntry(relPath)),
    openExclusiveFile: async (relPath, mode): Promise<TarExtractFileHandle> => {
      const targetPath = resolveEntry(relPath);
      await ensureOnce(dirname(targetPath));
      const fd = await open(targetPath, "wx", mode);
      return {
        write: async (bytes) => { await fd.write(bytes, 0, bytes.length); },
        chmod: (nextMode) => fd.chmod(nextMode),
        close: () => fd.close(),
      };
    },
    createSymlink: async (relPath, linkTarget) => {
      const targetPath = resolveEntry(relPath);
      await ensureOnce(dirname(targetPath));
      await symlink(linkTarget, targetPath);
    },
    realpathRoot: () => realpath(destDir),
    realpathEntry: (relPath) => realpath(resolveEntry(relPath)),
  };
}

export async function extractStrictTarGz(
  archivePath: string,
  destDir: string,
): Promise<void> {
  await mkdir(destDir, { recursive: true, mode: 0o755 });
  const sink = createTarExtractSink(makeToolExtractFs(destDir));
  const writer = new Writable({
    write(rawChunk, enc, done) {
      sink
        .writeChunk(chunkToBytes(rawChunk, enc))
        .then(() => {
          done();
        })
        .catch((err: unknown) => {
          done(err instanceof Error ? err : new Error(String(err)));
        });
    },
    final(done) {
      sink
        .finish()
        .then(() => {
          done();
        })
        .catch((err: unknown) => {
          done(err instanceof Error ? err : new Error(String(err)));
        });
    },
  });
  try {
    await pipeline(createReadStream(archivePath), createGunzip(), writer);
  } catch (err: unknown) {
    await sink.abort();
    if (err instanceof TarExtractError) {
      throw new Error(
        `归档 ${archivePath} 解压被严格解析器拒绝（${err.failure.code}）：${err.failure.message}`,
        { cause: err },
      );
    }
    throw err;
  }
}
