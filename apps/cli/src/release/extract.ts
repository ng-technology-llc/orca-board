import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { promisify } from "node:util";
import { createGunzip } from "node:zlib";
import {
  createTarEntryInspector,
  type InstalledReleaseMetadata,
  type TarInspectResult,
} from "@orca-board/contract";
import {
  readInstalledReleaseMetadata,
  verifySignedReleaseArtifact,
  type VerifiedReleaseArtifactResult,
  type VerifySignedReleaseArtifactOptions,
} from "./artifact-verify.ts";
import type { ReleaseVerificationErrorCode } from "./verify.ts";

const execFileAsync = promisify(execFile);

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

export async function inspectReleaseArchiveTarGz(
  archivePath: string,
): Promise<TarInspectResult> {
  const inspector = createTarEntryInspector();
  const gunzip = createGunzip();
  const source = createReadStream(archivePath);
  const stream = source.pipe(gunzip);
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(String(chunk), "utf8");
      inspector.push(bytes);
    }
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

async function ensureEmptyExtractDestination(destDir: string): Promise<string | null> {
  try {
    await mkdir(destDir, { recursive: true });
    const existing = await readdir(destDir);
    if (existing.length > 0) {
      return `Extraction destination "${destDir}" must be empty.`;
    }
    return null;
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    return `Unable to prepare extraction destination "${destDir}": ${detail}`;
  }
}

export async function extractVerifiedReleaseArchive(
  options: ExtractVerifiedReleaseArchiveOptions,
): Promise<ExtractVerifiedReleaseArchiveResult> {
  const verified = await verifySignedReleaseArtifact(options);
  if (!verified.ok) return verified;

  const tarCheck = await inspectReleaseArchiveTarGz(options.archivePath);
  if (!tarCheck.ok) {
    return {
      ok: false,
      code: "ARCHIVE_UNSAFE_ENTRIES",
      message: `Refusing to extract unsafe release archive (${tarCheck.code}): ${tarCheck.message}`,
    };
  }

  const destErr = await ensureEmptyExtractDestination(options.destDir);
  if (destErr !== null) {
    return { ok: false, code: "EXTRACT_DEST_NOT_EMPTY", message: destErr };
  }

  try {
    await execFileAsync("tar", [
      "-xzf",
      options.archivePath,
      "-C",
      options.destDir,
    ]);
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      code: "EXTRACT_FAILED",
      message: `Failed to extract release archive into "${options.destDir}": ${detail}`,
    };
  }

  const metaRes = await readInstalledReleaseMetadata(options.destDir);
  if (!metaRes.ok) {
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
    return {
      ok: false,
      code: "METADATA_MISMATCH",
      message: "Extracted release-metadata.json does not match the signed release manifest.",
    };
  }
  return { ...verified, destDir: options.destDir, metadata };
}
