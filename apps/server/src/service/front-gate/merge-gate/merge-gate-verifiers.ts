import { createHash } from "node:crypto";
import { isProtectedPath } from "@orca-board/leak-scan";
import type { MergeGateRequiredCheck } from "../../../adapters/config-schema.ts";
import { readGitBlob } from "./merge-gate-git-tree-reader.ts";
import type {
  CheckRunSummary,
  CommitSummary,
  GitTreeEntry,
  PrFileSummary,
  WorkflowRunSummary,
} from "./merge-gate-github-schemas.ts";
import {
  rejectEvidence,
  type FrontGatePushedCommitsReader,
  type InspectMergeGateResult,
  type MergeGateRunApi,
  type SealedTestSpec,
} from "./merge-gate-types.ts";
import { normalizeRepoPath } from "./seal-preflight.ts";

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

function inspectSingleTouchedPath(
  rawPath: string,
  allowedSet: ReadonlySet<string>,
  touchedPaths: Set<string>,
): InspectMergeGateResult {
  const normalized = normalizeRepoPath(rawPath);
  if (normalized === null || isProtectedPath(normalized)) {
    return rejectEvidence("protected_path", `Changed file touches invalid or protected path: ${rawPath}`);
  }
  if (!allowedSet.has(normalized)) {
    return rejectEvidence("out_of_scope_file", `File outside allowedPaths: ${rawPath}`);
  }
  touchedPaths.add(normalized);
  return { ok: true };
}

export function verifyPrFilesInScope(params: {
  readonly prFiles: readonly PrFileSummary[];
  readonly allowedPaths: readonly string[];
  readonly maxFiles: number;
}): InspectMergeGateResult {
  if (!Number.isSafeInteger(params.maxFiles) || params.maxFiles < 1) {
    return rejectEvidence(
      "too_many_files",
      `Invalid maxFiles limit: ${String(params.maxFiles)}`,
    );
  }
  const allowedSet = new Set<string>();
  for (const rawAllowed of params.allowedPaths) {
    const normalized = normalizeRepoPath(rawAllowed);
    if (normalized !== null) {
      allowedSet.add(normalized);
    }
  }
  const touchedPaths = new Set<string>();
  for (const file of params.prFiles) {
    const newCheck = inspectSingleTouchedPath(file.filename, allowedSet, touchedPaths);
    if (!newCheck.ok) return newCheck;
    if (file.previous_filename !== undefined) {
      const prevCheck = inspectSingleTouchedPath(file.previous_filename, allowedSet, touchedPaths);
      if (!prevCheck.ok) return prevCheck;
    }
  }
  if (touchedPaths.size > params.maxFiles) {
    return rejectEvidence(
      "too_many_files",
      `Changed file count ${String(touchedPaths.size)} exceeds maxFiles ${String(params.maxFiles)}`,
    );
  }
  return { ok: true };
}

export function verifyCommitsFrontGated(
  prCommits: readonly CommitSummary[],
  pushedCommits: FrontGatePushedCommitsReader,
): InspectMergeGateResult {
  for (const commit of prCommits) {
    const record = pushedCommits.getPushedCommit(commit.sha);
    if (record === null || record.sha !== commit.sha) {
      return rejectEvidence("commit_not_front_gated", `Commit not registered by front gate: ${commit.sha}`);
    }
    if (!record.allNoreply) {
      return rejectEvidence("commit_not_front_gated", `Commit failed noreply policy: ${commit.sha}`);
    }
  }
  return { ok: true };
}

function buildSuiteEventsMap(
  workflowRuns: readonly WorkflowRunSummary[],
): ReadonlyMap<number, ReadonlySet<string>> {
  const suiteEvents = new Map<number, Set<string>>();
  for (const run of workflowRuns) {
    const existing = suiteEvents.get(run.check_suite_id);
    if (existing !== undefined) {
      existing.add(run.event);
    } else {
      suiteEvents.set(run.check_suite_id, new Set([run.event]));
    }
  }
  return suiteEvents;
}

function hasMatchingPassingCheck(
  checkRuns: readonly CheckRunSummary[],
  suiteEvents: ReadonlyMap<number, ReadonlySet<string>>,
  required: MergeGateRequiredCheck,
): boolean {
  return checkRuns.some((run) => {
    if (run.name !== required.name) return false;
    if (run.status !== "completed" || run.conclusion !== "success") return false;
    const suiteId = run.check_suite?.id;
    if (suiteId === undefined) return false;
    return suiteEvents.get(suiteId)?.has(required.event) === true;
  });
}

export function verifyChecksAndRequired(params: {
  readonly checkRuns: readonly CheckRunSummary[];
  readonly workflowRuns: readonly WorkflowRunSummary[];
  readonly requiredChecks: readonly MergeGateRequiredCheck[];
  readonly expectedCommitSha: string;
}): InspectMergeGateResult {
  if (params.checkRuns.some((run) => run.head_sha !== params.expectedCommitSha)) {
    return rejectEvidence("evidence_inconsistent", "Check run head_sha does not match expectedCommitSha");
  }
  if (params.workflowRuns.some((run) => run.head_sha !== params.expectedCommitSha)) {
    return rejectEvidence("evidence_inconsistent", "Workflow run head_sha does not match expectedCommitSha");
  }
  const incomplete = params.checkRuns.find((run) => run.status !== "completed");
  if (incomplete !== undefined) {
    return rejectEvidence("check_incomplete", `Check "${incomplete.name}" is ${incomplete.status}`);
  }
  const failed = params.checkRuns.find((run) => run.conclusion !== "success");
  if (failed !== undefined) {
    return rejectEvidence(
      "check_not_success",
      `Check "${failed.name}" concluded with ${String(failed.conclusion)}`,
    );
  }
  if (params.requiredChecks.length === 0) {
    return rejectEvidence("required_check_missing", "Required checks list is empty");
  }
  const suiteEvents = buildSuiteEventsMap(params.workflowRuns);
  for (const required of params.requiredChecks) {
    if (!hasMatchingPassingCheck(params.checkRuns, suiteEvents, required)) {
      return rejectEvidence(
        "required_check_missing",
        `Missing required check "${required.name}" for event "${required.event}"`,
      );
    }
  }
  return { ok: true };
}
