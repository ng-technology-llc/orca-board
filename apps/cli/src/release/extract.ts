import { createReadStream } from "node:fs";
import {
  mkdir,
  open,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import {
  TarExtractError,
  createTarEntryInspector,
  createTarExtractSink,
  type InstalledReleaseMetadata,
  type TarExtractFileHandle,
  type TarExtractFs,
  type TarInspectResult,
} from "@orca-board/contract";
import {
  readInstalledReleaseMetadata,
  verifySignedReleaseArtifact,
  type VerifiedReleaseArtifactResult,
  type VerifySignedReleaseArtifactOptions,
} from "./artifact-verify.ts";
import type { ReleaseVerificationErrorCode } from "./verify.ts";

export type ExtractArchiveErrorCode =
  | ReleaseVerificationErrorCode
  | "ARCHIVE_UNSAFE_ENTRIES"
  | "EXTRACT_DEST_NOT_EMPTY"
  | "EXTRACT_FAILED"
  | "METADATA_MISMATCH";

export interface ExtractVerifiedReleaseArchiveOptions
  extends VerifySignedReleaseArtifactOptions {
  readonly destDir: string;
}

export type ExtractVerifiedReleaseArchiveResult =
  | (VerifiedReleaseArtifactResult & {
      readonly destDir: string;
      readonly metadata: InstalledReleaseMetadata;
    })
  | {
      readonly ok: false;
      readonly code: ExtractArchiveErrorCode;
      readonly message: string;
      readonly installedSeq?: number;
      readonly candidateSeq?: number;
    };

function toUint8Array(chunk: unknown, encoding: BufferEncoding): Uint8Array {
  if (chunk instanceof Uint8Array) return chunk;
  return Buffer.from(String(chunk), encoding);
}

function isErrnoWithCode(err: unknown, code: string): boolean {
  return err instanceof Error && "code" in err && err.code === code;
}

export async function inspectReleaseArchiveTarGz(
  archivePath: string,
): Promise<TarInspectResult> {
  const inspector = createTarEntryInspector();
  const sink = new Writable({
    write(chunk, encoding, callback) {
      inspector.push(toUint8Array(chunk, encoding));
      callback();
    },
  });
  try {
    await pipeline(createReadStream(archivePath), createGunzip(), sink);
    return inspector.finish();
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      code: "TAR_MALFORMED",
      message: `Failed to inspect release tar.gz archive (${detail}).`,
    };
  }
}

function createCliTarExtractFs(destDir: string): TarExtractFs {
  const ensuredDirs = new Set<string>([destDir]);
  async function ensureDirCached(dirPath: string): Promise<void> {
    if (ensuredDirs.has(dirPath)) return;
    await mkdir(dirPath, { recursive: true, mode: 0o755 });
    ensuredDirs.add(dirPath);
  }
  return {
    async ensureDir(relPath: string): Promise<void> {
      const target = relPath === "." ? destDir : join(destDir, relPath);
      await ensureDirCached(target);
    },
    async openExclusiveFile(relPath: string, mode: number): Promise<TarExtractFileHandle> {
      const fullPath = join(destDir, relPath);
      await ensureDirCached(dirname(fullPath));
      const handle = await open(fullPath, "wx", mode);
      return {
        async write(chunk: Uint8Array): Promise<void> {
          await handle.write(chunk, 0, chunk.length);
        },
        async chmod(nextMode: number): Promise<void> {
          await handle.chmod(nextMode);
        },
        async close(): Promise<void> {
          await handle.close();
        },
      };
    },
    async createSymlink(relPath: string, target: string): Promise<void> {
      const fullPath = join(destDir, relPath);
      await ensureDirCached(dirname(fullPath));
      await symlink(target, fullPath);
    },
    realpathRoot(): Promise<string> {
      return realpath(destDir);
    },
    realpathEntry(relPath: string): Promise<string> {
      return realpath(join(destDir, relPath));
    },
  };
}

async function prepareEmptyDestination(
  destDir: string,
): Promise<{ readonly ok: true; readonly created: boolean } | { readonly ok: false; readonly message: string }> {
  try {
    let existed = false;
    try {
      const st = await stat(destDir);
      if (!st.isDirectory()) {
        return { ok: false, message: `Extraction destination "${destDir}" is not a directory.` };
      }
      existed = true;
    } catch (err: unknown) {
      if (!isErrnoWithCode(err, "ENOENT")) throw err;
    }
    if (existed) {
      const existing = await readdir(destDir);
      if (existing.length > 0) {
        return { ok: false, message: `Extraction destination "${destDir}" must be empty.` };
      }
      return { ok: true, created: false };
    }
    await mkdir(destDir, { recursive: true, mode: 0o755 });
    return { ok: true, created: true };
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `Unable to prepare extraction destination "${destDir}": ${detail}` };
  }
}

async function cleanupFailedDestination(destDir: string, created: boolean): Promise<void> {
  if (created) {
    await rm(destDir, { recursive: true, force: true });
    return;
  }
  const items = await readdir(destDir);
  await Promise.all(
    items.map((name) => rm(join(destDir, name), { recursive: true, force: true })),
  );
}

async function extractTarGzStreamToDest(
  archivePath: string,
  destDir: string,
): Promise<
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "ARCHIVE_UNSAFE_ENTRIES" | "EXTRACT_FAILED"; readonly message: string }
> {
  const extractSink = createTarExtractSink(createCliTarExtractFs(destDir));
  const writable = new Writable({
    write(chunk, encoding, callback) {
      extractSink
        .writeChunk(toUint8Array(chunk, encoding))
        .then(() => {
          callback();
        })
        .catch((err: unknown) => {
          callback(err instanceof Error ? err : new Error(String(err)));
        });
    },
    final(callback) {
      extractSink
        .finish()
        .then(() => {
          callback();
        })
        .catch((err: unknown) => {
          callback(err instanceof Error ? err : new Error(String(err)));
        });
    },
  });
  try {
    await pipeline(createReadStream(archivePath), createGunzip(), writable);
    return { ok: true };
  } catch (err: unknown) {
    await extractSink.abort();
    if (err instanceof TarExtractError) {
      return {
        ok: false,
        code: "ARCHIVE_UNSAFE_ENTRIES",
        message: `Refusing unsafe release archive (${err.failure.code}): ${err.failure.message}`,
      };
    }
    if (isErrnoWithCode(err, "EEXIST")) {
      return {
        ok: false,
        code: "ARCHIVE_UNSAFE_ENTRIES",
        message: `Refusing archive entry that attempted to overwrite an existing path (${err instanceof Error ? err.message : String(err)}).`,
      };
    }
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      code: "EXTRACT_FAILED",
      message: `Failed to extract release archive into "${destDir}": ${detail}`,
    };
  }
}

export async function extractVerifiedReleaseArchive(
  options: ExtractVerifiedReleaseArchiveOptions,
): Promise<ExtractVerifiedReleaseArchiveResult> {
  const verified = await verifySignedReleaseArtifact(options);
  if (!verified.ok) return verified;

  const prep = await prepareEmptyDestination(options.destDir);
  if (!prep.ok) {
    return { ok: false, code: "EXTRACT_DEST_NOT_EMPTY", message: prep.message };
  }

  const extracted = await extractTarGzStreamToDest(options.archivePath, options.destDir);
  if (!extracted.ok) {
    await cleanupFailedDestination(options.destDir, prep.created);
    return extracted;
  }

  const metaRes = await readInstalledReleaseMetadata(options.destDir);
  if (!metaRes.ok) {
    await cleanupFailedDestination(options.destDir, prep.created);
    return {
      ok: false,
      code: "METADATA_MISMATCH",
      message: `Extracted archive metadata check failed: ${metaRes.message}`,
    };
  }
  const { metadata } = metaRes;
  if (
    metadata.version !== verified.manifest.version ||
    metadata.releaseSeq !== verified.manifest.releaseSeq ||
    metadata.tag !== verified.manifest.tag ||
    metadata.commitSha !== verified.manifest.commitSha ||
    metadata.target !== verified.artifact.target ||
    metadata.nodeVersion !== verified.manifest.nodeVersion
  ) {
    await cleanupFailedDestination(options.destDir, prep.created);
    return {
      ok: false,
      code: "METADATA_MISMATCH",
      message: "Extracted release-metadata.json does not match the signed release manifest.",
    };
  }
  return { ...verified, destDir: options.destDir, metadata };
}
