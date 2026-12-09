import { readCommitTreeEntries } from "./merge-gate-git-tree-reader.ts";
import {
  readCheckRuns,
  readCompareEvidence,
  readPrCommits,
  readPrFiles,
  readPullSummary,
  readWorkflowRuns,
} from "./merge-gate-github-reader.ts";
import type { PullSummary } from "./merge-gate-github-schemas.ts";
import {
  rejectEvidence,
  type InspectMergeGateInput,
  type InspectMergeGateResult,
} from "./merge-gate-types.ts";
import {
  verifyChecksAndRequired,
  verifyCommitsFrontGated,
  verifyCompareMatchesPr,
  verifyPrFilesInScope,
  verifySealedTestsInTree,
} from "./merge-gate-verifiers.ts";

export type { InspectMergeGateInput, InspectMergeGateResult };

async function verifyPrEvidenceBody(
  input: InspectMergeGateInput,
  prBefore: PullSummary,
): Promise<InspectMergeGateResult> {
  const targetPaths = input.sealedTests.map((entry) => entry.path);
  const treeRes = await readCommitTreeEntries(input.runApi, input.repo, input.expectedCommitSha, targetPaths);
  if (!treeRes.ok) return treeRes;

  const sealedRes = await verifySealedTestsInTree({
    runApi: input.runApi,
    repo: input.repo,
    sealedTests: input.sealedTests,
    treeEntries: treeRes.data,
  });
  if (!sealedRes.ok) return sealedRes;

  const prCommitsRes = await readPrCommits(input.runApi, input.repo, input.prNumber, prBefore.commits);
  if (!prCommitsRes.ok) return prCommitsRes;

  const prFilesRes = await readPrFiles(input.runApi, input.repo, input.prNumber, prBefore.changed_files);
  if (!prFilesRes.ok) return prFilesRes;

  const compareRes = await readCompareEvidence(
    input.runApi,
    input.repo,
    prBefore.base.sha,
    input.expectedCommitSha,
  );
  if (!compareRes.ok) return compareRes;

  const compareCheck = verifyCompareMatchesPr({
    prCommits: prCommitsRes.data,
    compareCommits: compareRes.data.commits,
    prFiles: prFilesRes.data,
    compareFiles: compareRes.data.files,
    expectedCommitSha: input.expectedCommitSha,
  });
  if (!compareCheck.ok) return compareCheck;

  const scopeCheck = verifyPrFilesInScope({
    prFiles: prFilesRes.data,
    allowedPaths: input.allowedPaths,
    maxFiles: input.maxFiles,
  });
  if (!scopeCheck.ok) return scopeCheck;

  const commitsCheck = verifyCommitsFrontGated(prCommitsRes.data, input.pushedCommits);
  if (!commitsCheck.ok) return commitsCheck;

  const checkRunsRes = await readCheckRuns(input.runApi, input.repo, input.expectedCommitSha);
  if (!checkRunsRes.ok) return checkRunsRes;

  const workflowRunsRes = await readWorkflowRuns(input.runApi, input.repo, input.expectedCommitSha);
  if (!workflowRunsRes.ok) return workflowRunsRes;

  return verifyChecksAndRequired({
    checkRuns: checkRunsRes.data,
    workflowRuns: workflowRunsRes.data,
    requiredChecks: input.requiredChecks,
    expectedCommitSha: input.expectedCommitSha,
  });
}

export async function inspectMergeGate(
  input: InspectMergeGateInput,
): Promise<InspectMergeGateResult> {
  if (!Number.isSafeInteger(input.maxFiles) || input.maxFiles < 1) {
    return rejectEvidence(
      "too_many_files",
      `Invalid maxFiles limit: ${String(input.maxFiles)}`,
    );
  }
  if (input.sealedTests.length === 0) {
    return rejectEvidence("sealed_test_mismatch", "Sealed tests list must not be empty");
  }
  const prBeforeRes = await readPullSummary(input.runApi, input.repo, input.prNumber);
  if (!prBeforeRes.ok) return prBeforeRes;
  if (prBeforeRes.data.head.sha !== input.expectedCommitSha) {
    return rejectEvidence(
      "head_sha_mismatch",
      `PR head SHA ${prBeforeRes.data.head.sha} does not match expected ${input.expectedCommitSha}`,
    );
  }

  const bodyResult = await verifyPrEvidenceBody(input, prBeforeRes.data);
  if (!bodyResult.ok) return bodyResult;

  const prAfterRes = await readPullSummary(input.runApi, input.repo, input.prNumber);
  if (!prAfterRes.ok) return prAfterRes;
  if (
    prAfterRes.data.head.sha !== input.expectedCommitSha ||
    prAfterRes.data.head.sha !== prBeforeRes.data.head.sha
  ) {
    return rejectEvidence(
      "head_sha_mismatch",
      `PR head SHA drifted during evidence collection to ${prAfterRes.data.head.sha}`,
    );
  }
  if (
    prAfterRes.data.base.sha !== prBeforeRes.data.base.sha ||
    prAfterRes.data.commits !== prBeforeRes.data.commits ||
    prAfterRes.data.changed_files !== prBeforeRes.data.changed_files
  ) {
    return rejectEvidence("evidence_inconsistent", "PR base or counts changed during evidence collection");
  }
  return { ok: true };
}
