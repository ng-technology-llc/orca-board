import {
  GitCommitShaSchema,
  type AcceptanceTestFileManifest,
  type AgentProvider,
  type AutoMergeFacts,
  type WorkGroupTrack,
} from "@orca-board/contract";
import type { ObservedPrCommitFile } from "../../../adapters/github-merge-adapter.ts";
import { arePathsWithinScope, evaluateFastTrackBounds, normalizeRepoPath } from "./fast-track-bounds.ts";

export interface CommitMergeGateEvidence {
  readonly expectedCommitSha: string;
  readonly track: WorkGroupTrack;
  readonly fastTrackMaxFiles: number;
  readonly isBugFix: boolean;
  readonly allowedPaths: readonly string[];
  readonly prHeadSha: string | null;
  readonly prMergeable: boolean;
  readonly prMerged: boolean;
  readonly mergeMethod: "rebase" | "merge" | "squash";
  readonly ciCommitSha: string | null;
  readonly ciAllGreen: boolean;
  readonly ciGuardPassed: boolean;
  readonly ciExecutedTestPaths: readonly string[];
  readonly ciBugReproFailedOnBase: boolean | null;
  readonly sealedAcceptanceManifest: readonly AcceptanceTestFileManifest[] | null;
  readonly observedFilesCommitSha: string | null;
  readonly observedAcceptanceFiles: readonly ObservedPrCommitFile[];
  readonly changedPaths: readonly string[];
  readonly verifierCommitSha: string | null;
  readonly verifierPassed: boolean;
  readonly workerProvider: AgentProvider | null;
  readonly verifierProvider: AgentProvider | null;
  readonly allowSingleProviderFallback?: boolean;
  readonly frontDeskCommitSha: string | null;
  readonly frontDeskPassed: boolean;
  readonly commitsCommitSha: string | null;
  readonly allCommitsPreserveNoreply: boolean;
}

/**
 * Test-only sabotage switches for permanent "must turn RED when guard is removed" self-tests.
 */
export interface MergeGateSabotage {
  readonly skipSameCommitBinding?: boolean;
  readonly skipAcceptanceTestsIntact?: boolean;
  readonly skipAcceptanceTestsExecuted?: boolean;
  readonly skipCiPassed?: boolean;
  readonly skipBugReproCheck?: boolean;
  readonly skipScopeCheck?: boolean;
  readonly skipFrontDeskCheck?: boolean;
  readonly skipCrossProviderCheck?: boolean;
  readonly skipPreserveAuthorRebase?: boolean;
  readonly skipOwnerApprovalGate?: boolean;
}

export interface CommitMergeGateResult {
  readonly canMerge: boolean;
  readonly facts: AutoMergeFacts;
  readonly blockingReasons: readonly string[];
}

function isSameSha(expected: string, actual: string | null, skipBinding: boolean): boolean {
  if (skipBinding) return true;
  if (actual === null) return false;
  return expected.toLowerCase() === actual.toLowerCase();
}

function checkAcceptanceIntegrity(
  manifest: readonly AcceptanceTestFileManifest[] | null,
  observed: readonly ObservedPrCommitFile[],
  sameCommit: boolean,
): boolean {
  if (!sameCommit || manifest === null || manifest.length === 0) return false;
  const byPath = new Map<string, ObservedPrCommitFile>();
  for (const file of observed) {
    byPath.set(normalizeRepoPath(file.path), file);
  }
  for (const expected of manifest) {
    const found = byPath.get(normalizeRepoPath(expected.path));
    if (found === undefined) return false;
    if (found.status === "removed" || found.mode !== expected.mode) return false;
    if (found.blobOid.toLowerCase() !== expected.blobOid.toLowerCase()) return false;
    if (found.sha256.toLowerCase() !== expected.sha256.toLowerCase()) return false;
  }
  return true;
}

function checkAcceptanceExecutedInCi(
  manifest: readonly AcceptanceTestFileManifest[] | null,
  executedPaths: readonly string[],
  sameCommit: boolean,
): boolean {
  if (!sameCommit || manifest === null || manifest.length === 0) return false;
  const executedSet = new Set(executedPaths.map(normalizeRepoPath));
  return manifest.every((f) => executedSet.has(normalizeRepoPath(f.path)));
}

function checkScopeValidity(evidence: CommitMergeGateEvidence, sameCommit: boolean): boolean {
  if (!sameCommit) return false;
  if (evidence.track === "fast_track") {
    return evaluateFastTrackBounds({
      paths: evidence.changedPaths,
      maxFiles: evidence.fastTrackMaxFiles,
      allowedPaths: evidence.allowedPaths,
    }).eligible;
  }
  return arePathsWithinScope(evidence.changedPaths, evidence.allowedPaths).withinScope;
}

function checkCrossProvider(evidence: CommitMergeGateEvidence): boolean {
  if (evidence.workerProvider === null || evidence.verifierProvider === null) return false;
  if (evidence.workerProvider !== evidence.verifierProvider) return true;
  return evidence.allowSingleProviderFallback === true;
}

function collectBlockingReasons(params: {
  readonly evidence: CommitMergeGateEvidence;
  readonly facts: AutoMergeFacts;
  readonly prMatchesExpected: boolean;
  readonly skipBugRepro: boolean;
}): readonly string[] {
  const { evidence, facts, prMatchesExpected, skipBugRepro } = params;
  const reasons: string[] = [];
  if (!prMatchesExpected) reasons.push("pr_head_sha_mismatch");
  if (!evidence.prMergeable || evidence.prMerged) reasons.push("pr_not_mergeable");
  if (!facts.ciPassed) reasons.push("ci_not_passed_on_commit");
  if (!facts.acceptanceTestsIntact) reasons.push("acceptance_tests_modified_or_missing");
  if (facts.acceptanceTestsExecutedInCi !== true) reasons.push("acceptance_tests_not_executed_in_ci");
  if (!skipBugRepro && evidence.isBugFix && facts.bugReproFailedOnBase !== true) {
    reasons.push("bug_repro_not_failed_on_base");
  }
  if (!facts.crossProviderVerified) reasons.push("cross_provider_verification_missing");
  if (!facts.verifierPassed) reasons.push("verifier_not_passed_on_commit");
  if (!facts.withinFrozenScope) reasons.push("changed_paths_out_of_scope");
  if (!facts.frontDeskPassed) reasons.push("front_desk_check_missing_for_commit");
  if (!facts.preserveAuthorNoreply) reasons.push("rebase_or_noreply_author_required");
  return reasons;
}

function buildInvalidShaResult(isBugFix: boolean): CommitMergeGateResult {
  return {
    canMerge: false,
    facts: {
      commitSha: null, ciPassed: false, acceptanceTestsIntact: false, acceptanceTestsExecutedInCi: false,
      bugReproFailedOnBase: isBugFix ? false : null, crossProviderVerified: false,
      verifierPassed: false, withinFrozenScope: false, frontDeskPassed: false, preserveAuthorNoreply: false,
    },
    blockingReasons: ["invalid_expected_commit_sha"],
  };
}

/**
 * Pure commit-pinned merge gate evaluator (ADR 0020 & Decisions #56):
 * verifies every required merge fact against the exact same 40-hex commitSha.
 */
export function evaluateCommitMergeGate(
  evidence: CommitMergeGateEvidence,
  sabotage?: MergeGateSabotage,
): CommitMergeGateResult {
  if (!GitCommitShaSchema.safeParse(evidence.expectedCommitSha).success) {
    return buildInvalidShaResult(evidence.isBugFix);
  }

  const expectedSha = evidence.expectedCommitSha.toLowerCase();
  const skipBinding = sabotage?.skipSameCommitBinding === true;
  const prMatches = isSameSha(expectedSha, evidence.prHeadSha, skipBinding);
  const ciMatches = isSameSha(expectedSha, evidence.ciCommitSha, skipBinding);
  const filesMatch = isSameSha(expectedSha, evidence.observedFilesCommitSha, skipBinding);
  const verifierMatches = isSameSha(expectedSha, evidence.verifierCommitSha, skipBinding);
  const frontDeskMatches = isSameSha(expectedSha, evidence.frontDeskCommitSha, skipBinding);
  const commitsMatch = isSameSha(expectedSha, evidence.commitsCommitSha, skipBinding);

  const ciPassed = sabotage?.skipCiPassed === true || (ciMatches && evidence.ciAllGreen && evidence.ciGuardPassed);
  const acceptanceTestsIntact =
    sabotage?.skipAcceptanceTestsIntact === true ||
    checkAcceptanceIntegrity(evidence.sealedAcceptanceManifest, evidence.observedAcceptanceFiles, filesMatch);
  const acceptanceTestsExecutedInCi =
    sabotage?.skipAcceptanceTestsExecuted === true ||
    checkAcceptanceExecutedInCi(evidence.sealedAcceptanceManifest, evidence.ciExecutedTestPaths, ciMatches);
  const bugReproFailedOnBase = evidence.isBugFix
    ? (sabotage?.skipBugReproCheck === true || (ciMatches && evidence.ciBugReproFailedOnBase === true))
    : null;
  const crossProviderVerified = sabotage?.skipCrossProviderCheck === true || checkCrossProvider(evidence);
  const verifierPassed = verifierMatches && evidence.verifierPassed;
  const withinFrozenScope = sabotage?.skipScopeCheck === true || checkScopeValidity(evidence, filesMatch);
  const frontDeskPassed = sabotage?.skipFrontDeskCheck === true || (frontDeskMatches && evidence.frontDeskPassed);
  const preserveAuthorNoreply =
    sabotage?.skipPreserveAuthorRebase === true ||
    (commitsMatch && evidence.mergeMethod === "rebase" && evidence.allCommitsPreserveNoreply);

  const facts: AutoMergeFacts = {
    commitSha: expectedSha,
    ciPassed,
    acceptanceTestsIntact,
    acceptanceTestsExecutedInCi,
    bugReproFailedOnBase,
    crossProviderVerified,
    verifierPassed,
    withinFrozenScope,
    frontDeskPassed,
    preserveAuthorNoreply,
  };
  const blockingReasons = collectBlockingReasons({
    evidence,
    facts,
    prMatchesExpected: prMatches,
    skipBugRepro: sabotage?.skipBugReproCheck === true,
  });
  return { canMerge: blockingReasons.length === 0, facts, blockingReasons };
}
