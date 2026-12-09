import type { InstalledReleaseMetadata } from "@orca-board/contract";
import {
  cleanupExtractedDestination,
  extractTarGzToEmptyDir,
  inspectTarGzFile,
  type TarGzExtractErrorCode,
  type TarInspectResult,
} from "@orca-board/host-runtime";
import {
  readInstalledReleaseMetadata,
  verifySignedReleaseArtifact,
  type VerifiedReleaseArtifactResult,
  type VerifySignedReleaseArtifactOptions,
} from "./artifact-verify.ts";
import type { ReleaseVerificationErrorCode } from "./verify.ts";

export type ExtractArchiveErrorCode =
  | ReleaseVerificationErrorCode
  | TarGzExtractErrorCode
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

export function inspectReleaseArchiveTarGz(
  archivePath: string,
): Promise<TarInspectResult> {
  return inspectTarGzFile(archivePath);
}

export async function extractVerifiedReleaseArchive(
  options: ExtractVerifiedReleaseArchiveOptions,
): Promise<ExtractVerifiedReleaseArchiveResult> {
  const verified = await verifySignedReleaseArtifact(options);
  if (!verified.ok) return verified;

  const extracted = await extractTarGzToEmptyDir(
    options.archivePath,
    options.destDir,
  );
  if (!extracted.ok) {
    return { ok: false, code: extracted.code, message: extracted.message };
  }

  const metaRes = await readInstalledReleaseMetadata(options.destDir);
  if (!metaRes.ok) {
    await cleanupExtractedDestination(options.destDir, extracted.createdDest);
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
    await cleanupExtractedDestination(options.destDir, extracted.createdDest);
    return {
      ok: false,
      code: "METADATA_MISMATCH",
      message:
        "Extracted release-metadata.json does not match the signed release manifest.",
    };
  }
  return { ...verified, destDir: options.destDir, metadata };
}
