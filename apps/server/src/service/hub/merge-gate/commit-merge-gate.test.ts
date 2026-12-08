import { expect, it } from "vitest";
import {
  evaluateCommitMergeGate,
  type CommitMergeGateEvidence,
  type MergeGateSabotage,
} from "./commit-merge-gate.ts";

const SHA_GOOD = "1111111111111111111111111111111111111111";
const SHA_OTHER = "2222222222222222222222222222222222222222";
const BLOB_GOOD = "3333333333333333333333333333333333333333";
const BLOB_TAMPERED = "4444444444444444444444444444444444444444";
const HASH_GOOD = "a".repeat(64);
const HASH_TAMPERED = "b".repeat(64);
const TEST_PATH = "apps/board/src/row.acceptance.test.tsx";

function makeValidEvidence(overrides: Partial<CommitMergeGateEvidence> = {}): CommitMergeGateEvidence {
  return {
    expectedCommitSha: SHA_GOOD,
    track: "fast_track",
    fastTrackMaxFiles: 3,
    isBugFix: false,
    allowedPaths: ["apps/board/src/row.tsx", TEST_PATH],
    prHeadSha: SHA_GOOD,
    prMergeable: true,
    prMerged: false,
    mergeMethod: "rebase",
    ciCommitSha: SHA_GOOD,
    ciAllGreen: true,
    ciGuardPassed: true,
    ciExecutedTestPaths: [TEST_PATH],
    ciBugReproFailedOnBase: null,
    sealedAcceptanceManifest: [{ path: TEST_PATH, blobOid: BLOB_GOOD, sha256: HASH_GOOD, mode: "100644" }],
    observedFilesCommitSha: SHA_GOOD,
    observedAcceptanceFiles: [{ path: TEST_PATH, blobOid: BLOB_GOOD, sha256: HASH_GOOD, mode: "100644", status: "added" }],
    changedPaths: ["apps/board/src/row.tsx", TEST_PATH],
    verifierCommitSha: SHA_GOOD,
    verifierPassed: true,
    workerProvider: "agy",
    verifierProvider: "claude_code",
    frontDeskCommitSha: SHA_GOOD,
    frontDeskPassed: true,
    commitsCommitSha: SHA_GOOD,
    allCommitsPreserveNoreply: true,
    ...overrides,
  };
}

function runPair(badEvidence: CommitMergeGateEvidence, sabotage: MergeGateSabotage) {
  return {
    clean: evaluateCommitMergeGate(badEvidence),
    sabotaged: evaluateCommitMergeGate(badEvidence, sabotage),
  };
}

it("passes when every fact is green and bound to the exact same commitSha", () => {
  const res = evaluateCommitMergeGate(makeValidEvidence());
  expect(res.canMerge).toBe(true);
  expect(res.blockingReasons).toEqual([]);
  expect(res.facts.commitSha).toBe(SHA_GOOD);
  expect(res.facts.acceptanceTestsIntact).toBe(true);
  expect(res.facts.acceptanceTestsExecutedInCi).toBe(true);
});

it("Sabotage self-test: removing acceptance-test-intact guard lets tampered acceptance test slip through", () => {
  const pair = runPair(
    makeValidEvidence({
      observedAcceptanceFiles: [{ path: TEST_PATH, blobOid: BLOB_TAMPERED, sha256: HASH_TAMPERED, mode: "100644", status: "modified" }],
    }),
    { skipAcceptanceTestsIntact: true },
  );
  expect(pair.clean.canMerge).toBe(false);
  expect(pair.clean.blockingReasons).toContain("acceptance_tests_modified_or_missing");
  expect(pair.sabotaged.canMerge).toBe(true);
});

it("Sabotage self-test: removing acceptance-test-executed-in-CI guard lets skipped tests slip through", () => {
  const pair = runPair(makeValidEvidence({ ciExecutedTestPaths: [] }), { skipAcceptanceTestsExecuted: true });
  expect(pair.clean.canMerge).toBe(false);
  expect(pair.clean.blockingReasons).toContain("acceptance_tests_not_executed_in_ci");
  expect(pair.sabotaged.canMerge).toBe(true);
});

it("Sabotage self-test: removing same-commit-SHA binding lets TOCTOU commit-swap slip through", () => {
  const pair = runPair(
    makeValidEvidence({ ciCommitSha: SHA_OTHER, frontDeskCommitSha: SHA_OTHER }),
    { skipSameCommitBinding: true },
  );
  expect(pair.clean.canMerge).toBe(false);
  expect(pair.clean.blockingReasons).toContain("ci_not_passed_on_commit");
  expect(pair.sabotaged.canMerge).toBe(true);
});

it("Sabotage self-test: removing CI-passed guard lets red CI slip through", () => {
  const pair = runPair(makeValidEvidence({ ciAllGreen: false }), { skipCiPassed: true });
  expect(pair.clean.canMerge).toBe(false);
  expect(pair.clean.blockingReasons).toContain("ci_not_passed_on_commit");
  expect(pair.sabotaged.canMerge).toBe(true);
});

it("Sabotage self-test: removing bug-fix base-repro guard lets non-reproducing bug fix slip through", () => {
  const pair = runPair(makeValidEvidence({ isBugFix: true, ciBugReproFailedOnBase: false }), { skipBugReproCheck: true });
  expect(pair.clean.canMerge).toBe(false);
  expect(pair.clean.blockingReasons).toContain("bug_repro_not_failed_on_base");
  expect(pair.sabotaged.canMerge).toBe(true);
});

it("Sabotage self-test: removing scope / fast-track bounds guard lets critical files slip through", () => {
  const pair = runPair(
    makeValidEvidence({ changedPaths: ["docs/adr/0020-segment-7-own-it-to-the-end.md", TEST_PATH] }),
    { skipScopeCheck: true },
  );
  expect(pair.clean.canMerge).toBe(false);
  expect(pair.clean.blockingReasons).toContain("changed_paths_out_of_scope");
  expect(pair.sabotaged.canMerge).toBe(true);
});

it("Sabotage self-test: removing front-desk guard lets unscanned push slip through", () => {
  const pair = runPair(makeValidEvidence({ frontDeskPassed: false }), { skipFrontDeskCheck: true });
  expect(pair.clean.canMerge).toBe(false);
  expect(pair.clean.blockingReasons).toContain("front_desk_check_missing_for_commit");
  expect(pair.sabotaged.canMerge).toBe(true);
});

it("Sabotage self-test: removing cross-provider guard lets same-provider self-approval slip through", () => {
  const pair = runPair(makeValidEvidence({ workerProvider: "agy", verifierProvider: "agy" }), { skipCrossProviderCheck: true });
  expect(pair.clean.canMerge).toBe(false);
  expect(pair.clean.blockingReasons).toContain("cross_provider_verification_missing");
  expect(pair.sabotaged.canMerge).toBe(true);
});

it("Sabotage self-test: removing rebase/noreply guard lets squash merge slip through", () => {
  const pair = runPair(makeValidEvidence({ mergeMethod: "squash" }), { skipPreserveAuthorRebase: true });
  expect(pair.clean.canMerge).toBe(false);
  expect(pair.clean.blockingReasons).toContain("rebase_or_noreply_author_required");
  expect(pair.sabotaged.canMerge).toBe(true);
});
