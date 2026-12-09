import { createHash } from "node:crypto";
import { readGitBlob } from "./merge-gate-git-tree-reader.ts";
import type {
  CommitSummary,
  GitTreeEntry,
  PrFileSummary,
} from "./merge-gate-github-schemas.ts";
import {
  rejectEvidence,
  type InspectMergeGateResult,
  type MergeGateRunApi,
  type SealedTestSpec,
} from "./merge-gate-types.ts";

export {
  verifyChecksAndRequired,
  verifyCommitsFrontGated,
  verifyPrFilesInScope,
} from "./merge-gate-check-verifiers.ts";

function computeGitBlobOid(bytes: Buffer): string {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`blob ${String(bytes.length)}\0`, "utf8"), bytes]))
    .digest("hex");
}

function computeSha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function areUniqueStringSetsEqual(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  if (leftSet.size !== left.length || rightSet.size !== right.length) {
    return false;
  }
  for (const item of leftSet) {
    if (!rightSet.has(item)) {
      return false;
    }
  }
  return true;
}

async function verifySingleSealedTest(params: {
  readonly runApi: MergeGateRunApi;
  readonly repo: string;
  readonly sealed: SealedTestSpec;
  readonly treeEntries: ReadonlyMap<string, GitTreeEntry>;
}): Promise<InspectMergeGateResult> {
  const { sealed } = params;
  const entry = params.treeEntries.get(sealed.path);
  if (entry === undefined || entry.type !== "blob") {
    return rejectEvidence("sealed_test_mismatch", `Sealed test missing from commit tree: ${sealed.path}`);
  }
  if (entry.mode !== sealed.mode) {
    return rejectEvidence(
      "sealed_test_mismatch",
      `Sealed test mode mismatch for ${sealed.path}: expected ${sealed.mode}, got ${entry.mode}`,
    );
  }
  if (entry.sha !== sealed.blobOid) {
    return rejectEvidence("sealed_test_mismatch", `Sealed test blob OID mismatch for ${sealed.path}`);
  }
  const blobRes = await readGitBlob(params.runApi, params.repo, entry.sha);
  if (!blobRes.ok) {
    return blobRes;
  }
  if (blobRes.data.sha !== sealed.blobOid || blobRes.data.encoding !== "base64") {
    return rejectEvidence("sealed_test_mismatch", `Unexpected blob metadata for ${sealed.path}`);
  }
  const rawBytes = Buffer.from(blobRes.data.content.replace(/\s+/gu, ""), "base64");
  if (computeSha256Hex(rawBytes) !== sealed.sha256) {
    return rejectEvidence("sealed_test_mismatch", `Sealed test SHA-256 mismatch for ${sealed.path}`);
  }
  if (computeGitBlobOid(rawBytes) !== sealed.blobOid) {
    return rejectEvidence("sealed_test_mismatch", `Sealed test computed git blob OID mismatch for ${sealed.path}`);
  }
  return { ok: true };
}

export async function verifySealedTestsInTree(params: {
  readonly runApi: MergeGateRunApi;
  readonly repo: string;
  readonly sealedTests: readonly SealedTestSpec[];
  readonly treeEntries: ReadonlyMap<string, GitTreeEntry>;
}): Promise<InspectMergeGateResult> {
  if (params.sealedTests.length === 0) {
    return rejectEvidence("sealed_test_mismatch", "Sealed tests list must not be empty");
  }
  for (const sealed of params.sealedTests) {
    const check = await verifySingleSealedTest({
      runApi: params.runApi,
      repo: params.repo,
      sealed,
      treeEntries: params.treeEntries,
    });
    if (!check.ok) return check;
  }
  return { ok: true };
}

function fileCompareKey(file: PrFileSummary): string {
  return `${file.filename}\0${file.previous_filename ?? ""}`;
}

function hasMissingRenameSource(files: readonly PrFileSummary[]): boolean {
  return files.some(
    (file) => file.status === "renamed" && file.previous_filename === undefined,
  );
}

export function verifyCompareMatchesPr(params: {
  readonly prCommits: readonly CommitSummary[];
  readonly compareCommits: readonly CommitSummary[];
  readonly prFiles: readonly PrFileSummary[];
  readonly compareFiles: readonly PrFileSummary[];
  readonly expectedCommitSha: string;
}): InspectMergeGateResult {
  const lastPrSha = params.prCommits.at(-1)?.sha;
  const lastCompareSha = params.compareCommits.at(-1)?.sha;
  if (lastPrSha !== params.expectedCommitSha || lastCompareSha !== params.expectedCommitSha) {
    return rejectEvidence("evidence_inconsistent", "Last commit SHA does not match expectedCommitSha");
  }
  const prShas = params.prCommits.map((commit) => commit.sha);
  const compareShas = params.compareCommits.map((commit) => commit.sha);
  if (!areUniqueStringSetsEqual(prShas, compareShas)) {
    return rejectEvidence("evidence_inconsistent", "PR commits do not match compare commits");
  }
  if (hasMissingRenameSource(params.prFiles) || hasMissingRenameSource(params.compareFiles)) {
    return rejectEvidence("evidence_inconsistent", "Renamed file entry is missing previous_filename");
  }
  const prFileKeys = params.prFiles.map(fileCompareKey);
  const compareFileKeys = params.compareFiles.map(fileCompareKey);
  if (!areUniqueStringSetsEqual(prFileKeys, compareFileKeys)) {
    return rejectEvidence("evidence_inconsistent", "PR files do not match compare files");
  }
  return { ok: true };
}
