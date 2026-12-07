import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  InstalledReleaseMetadataSchema,
  RELEASE_METADATA_FILENAME,
  parseJson,
  type InstalledReleaseMetadata,
  type ReleaseArtifactEntry,
  type ReleaseTarget,
} from "@orca-board/contract";
import {
  hexDigestsEqual,
  verifySignedReleaseManifest,
  type ReleaseVerificationFailure,
  type VerifiedReleaseManifestResult,
  type VerifySignedReleaseManifestOptions,
} from "./verify.ts";

export interface VerifiedReleaseArtifactResult extends VerifiedReleaseManifestResult {
  readonly artifact: ReleaseArtifactEntry;
}

export type VerifyReleaseArtifactResult =
  | VerifiedReleaseArtifactResult
  | ReleaseVerificationFailure;

export interface VerifySignedReleaseArtifactOptions
  extends VerifySignedReleaseManifestOptions {
  readonly target: ReleaseTarget;
  readonly archivePath: string;
}

export type ReadInstalledMetadataResult =
  | { readonly ok: true; readonly metadata: InstalledReleaseMetadata }
  | {
      readonly ok: false;
      readonly code: "METADATA_MISSING" | "METADATA_INVALID";
      readonly message: string;
    };

export function computeFileSha256AndSize(
  filePath: string,
): Promise<{ readonly sha256: string; readonly sizeBytes: number }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const hash = createHash("sha256");
    let sizeBytes = 0;
    const stream = createReadStream(filePath);
    stream.on("data", (chunk: string | Buffer) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      sizeBytes += buf.length;
      hash.update(buf);
    });
    stream.once("error", rejectPromise);
    stream.once("end", () => {
      resolvePromise({ sha256: hash.digest("hex"), sizeBytes });
    });
  });
}

export async function verifySignedReleaseArtifact(
  options: VerifySignedReleaseArtifactOptions,
): Promise<VerifyReleaseArtifactResult> {
  const verified = await verifySignedReleaseManifest(options);
  if (!verified.ok) return verified;

  const artifact = verified.manifest.artifacts.find(
    (entry) => entry.target === options.target,
  );
  if (artifact === undefined) {
    return {
      ok: false,
      code: "TARGET_NOT_FOUND",
      message: `Release manifest does not contain target "${options.target}".`,
    };
  }

  let actual: { readonly sha256: string; readonly sizeBytes: number };
  try {
    actual = await computeFileSha256AndSize(options.archivePath);
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      code: "ARTIFACT_UNREADABLE",
      message: `Unable to read release archive ${options.archivePath}: ${detail}`,
    };
  }
  if (actual.sizeBytes !== artifact.sizeBytes) {
    return {
      ok: false,
      code: "ARTIFACT_SIZE_MISMATCH",
      message: `Release archive size mismatch: expected ${String(artifact.sizeBytes)} bytes, got ${String(actual.sizeBytes)}.`,
    };
  }
  if (!hexDigestsEqual(actual.sha256, artifact.sha256)) {
    return {
      ok: false,
      code: "ARTIFACT_SHA256_MISMATCH",
      message: `Release archive SHA-256 mismatch for ${artifact.filename}.`,
    };
  }
  return { ...verified, artifact };
}

export async function readInstalledReleaseMetadata(
  versionRootDir: string,
): Promise<ReadInstalledMetadataResult> {
  const metadataPath = join(versionRootDir, RELEASE_METADATA_FILENAME);
  let raw: string;
  try {
    raw = await readFile(metadataPath, "utf8");
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return {
        ok: false,
        code: "METADATA_MISSING",
        message: `Installed release metadata not found at ${metadataPath}.`,
      };
    }
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      code: "METADATA_INVALID",
      message: `Failed to read installed release metadata at ${metadataPath}: ${detail}`,
    };
  }
  try {
    const metadata = parseJson(raw, InstalledReleaseMetadataSchema);
    return { ok: true, metadata };
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      code: "METADATA_INVALID",
      message: `Installed release metadata at ${metadataPath} is invalid: ${detail}`,
    };
  }
}
