import { lstat, open, realpath, stat, type FileHandle } from "node:fs/promises";
import { relative, resolve } from "node:path";

export interface FileStatResult {
  readonly exists: boolean;
  readonly inode: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
}

export interface FileRangeResult {
  readonly exists: boolean;
  readonly inode: string;
  readonly sizeBytes: number;
  readonly offsetBytes: number;
  readonly bytes: Buffer;
}

export interface FileSliceReaderPort {
  statFile(filePath: string): Promise<FileStatResult>;
  readRange(
    filePath: string,
    offsetBytes: number,
    maxBytes: number,
  ): Promise<FileRangeResult>;
  readTail(filePath: string, maxBytes: number): Promise<FileRangeResult>;
  readSafeContainedFile?(
    filePath: string,
    allowedRootDir: string,
    maxBytes: number,
  ): Promise<Buffer | null>;
}

const MISSING_STAT: FileStatResult = {
  exists: false,
  inode: "",
  sizeBytes: 0,
  mtimeMs: 0,
};

function isMissingFileError(err: unknown): boolean {
  if (!(err instanceof Error) || !("code" in err)) {
    return false;
  }
  return err.code === "ENOENT" || err.code === "ENOTDIR";
}

function formatInode(dev: number | bigint, ino: number | bigint): string {
  return `${String(dev)}:${String(ino)}`;
}

async function readExactRange(
  handle: FileHandle,
  offsetBytes: number,
  toRead: number,
): Promise<Buffer> {
  if (toRead <= 0) {
    return Buffer.alloc(0);
  }
  const buffer = Buffer.allocUnsafe(toRead);
  let filled = 0;
  while (filled < toRead) {
    const res = await handle.read(buffer, filled, toRead - filled, offsetBytes + filled);
    if (res.bytesRead === 0) {
      break;
    }
    filled += res.bytesRead;
  }
  return filled === toRead ? buffer : buffer.subarray(0, filled);
}

async function readLocalBytes(
  filePath: string,
  computeOffset: (sizeBytes: number) => number,
  maxBytes: number,
): Promise<FileRangeResult> {
  const safeMax = Math.max(0, Math.floor(maxBytes));
  try {
    const handle = await open(filePath, "r");
    try {
      const info = await handle.stat({ bigint: true });
      const sizeBytes = Number(info.size);
      const inode = formatInode(info.dev, info.ino);
      const offsetBytes = Math.max(0, Math.min(sizeBytes, computeOffset(sizeBytes)));
      const toRead = Math.min(safeMax, Math.max(0, sizeBytes - offsetBytes));
      const bytes = await readExactRange(handle, offsetBytes, toRead);
      return { exists: true, inode, sizeBytes, offsetBytes, bytes };
    } finally {
      await handle.close();
    }
  } catch (err: unknown) {
    if (isMissingFileError(err)) {
      return { exists: false, inode: "", sizeBytes: 0, offsetBytes: 0, bytes: Buffer.alloc(0) };
    }
    throw err;
  }
}

async function readSafeLocalContainedFile(
  filePath: string,
  allowedRootDir: string,
  maxBytes: number,
): Promise<Buffer | null> {
  try {
    const linkInfo = await lstat(filePath);
    if (linkInfo.isSymbolicLink() || !linkInfo.isFile()) return null;
    const [realRoot, realFile] = await Promise.all([
      realpath(allowedRootDir),
      realpath(filePath),
    ]);
    const rel = relative(resolve(realRoot), resolve(realFile));
    if (rel.length === 0 || rel.startsWith("..") || rel.includes("..")) return null;
  } catch (err: unknown) {
    if (
      err instanceof Error &&
      "code" in err &&
      (err.code === "ENOENT" || err.code === "ENOTDIR" || err.code === "EACCES" || err.code === "EPERM")
    ) {
      return null;
    }
    throw err;
  }
  const slice = await readLocalBytes(filePath, () => 0, maxBytes);
  return slice.exists ? slice.bytes : null;
}

export function createLocalFileSliceReader(): FileSliceReaderPort {
  return {
    async statFile(filePath: string): Promise<FileStatResult> {
      try {
        const info = await stat(filePath, { bigint: true });
        return {
          exists: true,
          inode: formatInode(info.dev, info.ino),
          sizeBytes: Number(info.size),
          mtimeMs: Number(info.mtimeMs),
        };
      } catch (err: unknown) {
        if (isMissingFileError(err)) return MISSING_STAT;
        throw err;
      }
    },
    readRange(filePath: string, offsetBytes: number, maxBytes: number): Promise<FileRangeResult> {
      return readLocalBytes(filePath, () => Math.max(0, Math.floor(offsetBytes)), maxBytes);
    },
    readTail(filePath: string, maxBytes: number): Promise<FileRangeResult> {
      const safeMax = Math.max(0, Math.floor(maxBytes));
      return readLocalBytes(filePath, (sizeBytes) => Math.max(0, sizeBytes - safeMax), safeMax);
    },
    readSafeContainedFile: readSafeLocalContainedFile,
  };
}
