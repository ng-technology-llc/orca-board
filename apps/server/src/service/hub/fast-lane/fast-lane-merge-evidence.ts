import type { AgentProvider, GithubRepoSlug, WorkGroupId } from "@orca-board/contract";
import type { StoredWorkGroupSpec } from "../../../adapters/sqlite-fast-lane.ts";
import { evaluateCommitMergeGate, type CommitMergeGateResult } from "../merge-gate/commit-merge-gate.ts";
import type { FastLaneRelayServiceOptions } from "./fast-lane-types.ts";

function findLatestRoleProvider(
  options: FastLaneRelayServiceOptions,
  workGroupId: WorkGroupId,
  issueNumber: number,
  role: "worker" | "verifier",
): { readonly provider: AgentProvider | null; readonly singleProviderFallback: boolean } {
  const matches = options.store.roleRuntime
    .listRoleInstances(true)
    .filter((r) => r.roleInstance.workGroupId === workGroupId && r.roleInstance.issueNumber === issueNumber && r.roleInstance.role === role);
  const latest = matches[matches.length - 1];
  return {
    provider: latest?.roleInstance.provider ?? null,
    singleProviderFallback: latest?.roleInstance.singleProviderFallback === true,
  };
}

function findLatestVerificationReport(
  options: FastLaneRelayServiceOptions,
  workGroupId: WorkGroupId,
  issueNumber: number,
): { readonly commitSha: string | null; readonly passed: boolean } {
  const reports = options.store.fastLane.listRoleReports(workGroupId, "verification_completed");
  for (let i = reports.length - 1; i >= 0; i -= 1) {
    const rec = reports[i];
    if (rec?.payload.kind === "verification_completed" && rec.payload.issueNumber === issueNumber) {
      return { commitSha: rec.payload.commitSha, passed: rec.payload.verdict === "passed" };
    }
  }
  return { commitSha: null, passed: false };
}

export async function collectMergeGateEvaluation(params: {
  readonly options: FastLaneRelayServiceOptions;
  readonly spec: StoredWorkGroupSpec;
  readonly repo: GithubRepoSlug;
  readonly prNumber: number;
  readonly expectedCommitSha: string;
}): Promise<{ readonly ok: true; readonly gate: CommitMergeGateResult } | { readonly ok: false; readonly reason: string }> {
  const { options, spec, repo, prNumber, expectedCommitSha } = params;
  const manifest = options.store.fastLane.getAcceptanceManifest(spec.workGroupId, spec.issueNumber);
  const config = options.loadLiveConfig();
  const inspected = await options.githubMergeGate.inspectPullRequest({
    repo,
    prNumber,
    sealedManifest: manifest?.testFiles ?? null,
    ...(config.frontGate.allowed_git_author_email !== undefined
      ? { allowedAuthorEmail: config.frontGate.allowed_git_author_email }
      : {}),
  });
  if (!inspected.ok) return { ok: false, reason: inspected.reason };

  const frontGatePush = options.frontGateStore.getVerifiedPushedCommit(spec.projectId, expectedCommitSha);
  const workerInfo = findLatestRoleProvider(options, spec.workGroupId, spec.issueNumber, "worker");
  const verifierInfo = findLatestRoleProvider(options, spec.workGroupId, spec.issueNumber, "verifier");
  const verReport = findLatestVerificationReport(options, spec.workGroupId, spec.issueNumber);
  const snap = inspected.snapshot;

  const gate = evaluateCommitMergeGate(
    {
      expectedCommitSha,
      track: "fast_track",
      fastTrackMaxFiles: config.hub.fast_track_max_files,
      isBugFix: spec.isBugFix,
      allowedPaths: spec.allowedPaths,
      prHeadSha: snap.headSha,
      prMergeable: snap.mergeable,
      prMerged: snap.merged,
      mergeMethod: "rebase",
      ciCommitSha: snap.headSha,
      ciAllGreen: snap.ciAllGreen,
      ciGuardPassed: snap.ciGuardPassed,
      ciExecutedTestPaths: snap.ciExecutedTestPaths,
      ciBugReproFailedOnBase: snap.ciBugReproFailedOnBase,
      sealedAcceptanceManifest: manifest?.testFiles ?? null,
      observedFilesCommitSha: snap.headSha,
      observedAcceptanceFiles: snap.observedAcceptanceFiles,
      changedPaths: snap.changedPaths,
      verifierCommitSha: verReport.commitSha,
      verifierPassed: verReport.passed,
      workerProvider: workerInfo.provider,
      verifierProvider: verifierInfo.provider,
      allowSingleProviderFallback: verifierInfo.singleProviderFallback,
      frontDeskCommitSha: frontGatePush?.commitSha ?? null,
      frontDeskPassed: frontGatePush !== null,
      commitsCommitSha: snap.headSha,
      allCommitsPreserveNoreply: snap.allCommitsPreserveNoreply && (frontGatePush?.allNoreply ?? true),
    },
    options.mergeGateSabotage,
  );
  return { ok: true, gate };
}
