import {
  LOCAL_MACHINE_CODE,
  type FrontGateBlockId,
  type FrontGateFinding,
  type GithubRepoSlug,
  type PushCodeInput,
} from "@orca-board/contract";
import type { PreparedBundleInspection } from "../../adapters/front-gate/outbound-types.ts";
import type { AuthenticatedCredential } from "../auth-service.ts";
import {
  computeCanonicalFingerprint,
  computeGitPushFingerprint,
  formatActorLabel,
  normalizeSafeErrorCode,
  summarizePushTarget,
} from "./front-gate-helpers.ts";
import type {
  FrontGateInternalHooks,
  FrontGateServiceError,
  FrontGateServiceOptions,
  PushCodeServiceResult,
} from "./front-gate-types.ts";
import { evaluateGitPushPolicy, isCommitAllNoreply } from "./git-policy-checker.ts";
import { deduplicateFindings } from "./leak-scanner.ts";

function checkPushMachineAccess(
  caller: AuthenticatedCredential,
  input: PushCodeInput,
): FrontGateServiceError | null {
  if (caller.identity.kind === "owner") return null;
  if (caller.identity.kind !== "role") {
    return { ok: false, code: "FORBIDDEN", identity: caller.identity.kind, procedure: "frontGate.pushCode" };
  }
  if (caller.identity.machineCode === LOCAL_MACHINE_CODE) {
    return { ok: false, code: "OWNER_MACHINE_FORBIDDEN_FOR_ROLE", machineCode: LOCAL_MACHINE_CODE };
  }
  if (input.source.kind !== "machine_repo") return null;
  const targetMachine = input.source.machineCode ?? caller.identity.machineCode;
  if (targetMachine === LOCAL_MACHINE_CODE) {
    return { ok: false, code: "OWNER_MACHINE_FORBIDDEN_FOR_ROLE", machineCode: LOCAL_MACHINE_CODE };
  }
  if (targetMachine !== caller.identity.machineCode) {
    return { ok: false, code: "FORBIDDEN", identity: caller.identity.kind, procedure: "frontGate.pushCode" };
  }
  return null;
}

async function resolvePushBundleBytes(
  options: FrontGateServiceOptions,
  hooks: FrontGateInternalHooks,
  caller: AuthenticatedCredential,
  input: PushCodeInput,
): Promise<{ readonly ok: true; readonly bytes: Buffer } | FrontGateServiceError> {
  if (input.source.kind === "bundle") {
    return { ok: true, bytes: Buffer.from(input.source.bundleBase64, "base64") };
  }
  const targetMachine =
    input.source.machineCode ??
    (caller.identity.kind === "owner" ? LOCAL_MACHINE_CODE : caller.identity.machineCode);
  const hcMachineName = hooks.resolveHcMachineName(targetMachine);
  if (hcMachineName === null) {
    return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: targetMachine };
  }
  const fetched = await options.gitBareRepo.fetchBundleFromMachine({
    machineCode: targetMachine,
    hcMachineName,
    repoPath: input.source.repoPath,
    branch: input.branch,
    ...(input.source.baseRef !== undefined ? { baseRef: input.source.baseRef } : {}),
  });
  if (!fetched.ok) {
    return fetched.kind === "unreachable"
      ? { ok: false, code: "MACHINE_UNREACHABLE", machineCode: targetMachine }
      : { ok: false, code: "FRONT_GATE_UPSTREAM_FAILED", channel: "git_push", reason: normalizeSafeErrorCode(fetched.reason, "git_bundle_fetch_failed") };
  }
  return { ok: true, bytes: fetched.bundleBytes };
}

async function collectAllPushFindings(
  options: FrontGateServiceOptions,
  protectedBranches: readonly string[],
  input: PushCodeInput,
  prepared: PreparedBundleInspection,
): Promise<{ readonly ok: true; readonly findings: readonly FrontGateFinding[] } | FrontGateServiceError> {
  const policyFindings = evaluateGitPushPolicy(input.branch, prepared.commits, {
    protectedBranches,
    remoteDefaultBranch: prepared.remoteDefaultBranch,
    ...(options.allowedGitAuthorEmail !== undefined ? { allowedGitAuthorEmail: options.allowedGitAuthorEmail } : {}),
    ...(options.maxBinaryFileBytes !== undefined ? { maxBinaryFileBytes: options.maxBinaryFileBytes } : {}),
    ...(options.maxSingleFileBytes !== undefined ? { maxSingleFileBytes: options.maxSingleFileBytes } : {}),
    ...(options.maxTotalDiffBytes !== undefined ? { maxTotalDiffBytes: options.maxTotalDiffBytes } : {}),
    ...(options.maxPushCommits !== undefined ? { maxPushCommits: options.maxPushCommits } : {}),
  });
  const scanRes = await options.leakScanner.scanVirtualFiles({
    files: prepared.virtualFiles,
    ...(prepared.trustedGitleaksConfigPath !== null
      ? { defaultConfigPath: prepared.trustedGitleaksConfigPath }
      : {}),
  });
  if (!scanRes.ok) {
    return { ok: false, code: "FRONT_GATE_SCANNER_UNAVAILABLE", reason: normalizeSafeErrorCode(scanRes.reason, "scanner_unavailable") };
  }
  return {
    ok: true,
    findings: deduplicateFindings([...policyFindings, ...scanRes.findings]),
  };
}

function buildBlockedPushOutput(params: {
  readonly input: PushCodeInput;
  readonly saved: {
    readonly id: FrontGateBlockId;
    readonly contentFingerprint: string;
    readonly allowable: boolean;
    readonly findings: readonly FrontGateFinding[];
  };
}): PushCodeServiceResult {
  return {
    ok: true,
    output: {
      outcome: "blocked",
      projectId: params.input.projectId,
      branch: params.input.branch,
      blockId: params.saved.id,
      contentFingerprint: params.saved.contentFingerprint,
      allowable: params.saved.allowable,
      findings: [...params.saved.findings],
    },
  };
}

function recordPushedCommitsForPush(params: {
  readonly options: FrontGateServiceOptions;
  readonly caller: AuthenticatedCredential;
  readonly input: PushCodeInput;
  readonly githubRepo: GithubRepoSlug;
  readonly prepared: PreparedBundleInspection;
  readonly approvedBlockId: FrontGateBlockId | null;
}): void {
  const { options, caller, input, githubRepo, prepared, approvedBlockId } = params;
  const pushedAt = (options.now ?? (() => new Date()))().toISOString();
  const actorLabel = formatActorLabel(caller.identity);
  options.store.recordPushedCommits(
    prepared.commits.map((commit) => ({
      projectId: input.projectId,
      githubRepo,
      commitSha: commit.sha.toLowerCase(),
      branch: input.branch,
      allNoreply: isCommitAllNoreply(commit, options.allowedGitAuthorEmail),
      actorKind: caller.identity.kind,
      actorLabel,
      approvedBlockId,
      pushedAt,
    })),
  );
}

async function finalizePreparedPush(params: {
  readonly options: FrontGateServiceOptions;
  readonly hooks: FrontGateInternalHooks;
  readonly protectedBranches: readonly string[];
  readonly caller: AuthenticatedCredential;
  readonly input: PushCodeInput;
  readonly githubRepo: GithubRepoSlug;
  readonly prepared: PreparedBundleInspection;
}): Promise<PushCodeServiceResult> {
  const { options, hooks, caller, input, prepared } = params;
  const findingsRes = await collectAllPushFindings(options, params.protectedBranches, input, prepared);
  if (!findingsRes.ok) return findingsRes;

  const forceWithLease = input.forceWithLease === true;
  const fp = computeGitPushFingerprint({ projectId: input.projectId, branch: input.branch, forceWithLease, commits: prepared.commits });
  let approvedBlockId: FrontGateBlockId | null = null;
  if (findingsRes.findings.length > 0) {
    approvedBlockId = hooks.tryConsumeApproval({
      caller, channel: "git_push", action: "push_branch", projectId: input.projectId,
      contentFingerprint: fp, currentFindings: findingsRes.findings,
    });
    if (approvedBlockId === null) {
      const saved = hooks.recordBlockAndNotify({
        caller, channel: "git_push", action: "push_branch", projectId: input.projectId,
        targetSummary: summarizePushTarget(params.githubRepo, input.branch),
        contentFingerprint: fp, findings: findingsRes.findings,
      });
      return buildBlockedPushOutput({ input, saved });
    }
  }

  recordPushedCommitsForPush({ options, caller, input, githubRepo: params.githubRepo, prepared, approvedBlockId });
  const pushRes = await prepared.pushStagingRef({ branch: input.branch, forceWithLease });
  if (!pushRes.ok) {
    return {
      ok: false, code: "FRONT_GATE_UPSTREAM_FAILED", channel: "git_push",
      reason: normalizeSafeErrorCode(pushRes.reason, "git_push_failed"),
    };
  }
  hooks.recordAllowedAudit({
    caller, channel: "git_push", action: "push_branch", projectId: input.projectId,
    contentFingerprint: fp, findings: findingsRes.findings, approvedBlockId,
  });
  return {
    ok: true,
    output: {
      outcome: "pushed", projectId: input.projectId, branch: input.branch,
      pushedCommitCount: prepared.commits.length, headSha: prepared.headSha ?? "0".repeat(40), approvedBlockId,
    },
  };
}

export async function executeFrontGatePushCode(params: {
  readonly options: FrontGateServiceOptions;
  readonly hooks: FrontGateInternalHooks;
  readonly protectedBranches: readonly string[];
  readonly caller: AuthenticatedCredential;
  readonly input: PushCodeInput;
}): Promise<PushCodeServiceResult> {
  const { options, hooks, caller, input } = params;
  const machineErr = checkPushMachineAccess(caller, input);
  if (machineErr !== null) return machineErr;
  const accessErr = hooks.checkOutboundAccess(caller, input.projectId, "frontGate.pushCode");
  if (accessErr !== null) return accessErr;

  const repo = options.store.getProjectRepo(input.projectId);
  if (repo === null) return { ok: false, code: "PROJECT_REPO_NOT_REGISTERED", projectId: input.projectId };
  const bundleRes = await resolvePushBundleBytes(options, hooks, caller, input);
  if (!bundleRes.ok) return bundleRes;

  const prep = await options.gitBareRepo.prepareAndInspectBundle({
    projectId: input.projectId, remoteUrl: repo.remoteUrl, branch: input.branch, bundleBytes: bundleRes.bytes,
    ...(options.maxSingleFileBytes !== undefined ? { maxSingleFileBytes: options.maxSingleFileBytes } : {}),
    ...(options.maxTotalDiffBytes !== undefined ? { maxTotalDiffBytes: options.maxTotalDiffBytes } : {}),
    ...(options.maxPushCommits !== undefined ? { maxPushCommits: options.maxPushCommits } : {}),
  });
  if (!prep.ok) {
    if (prep.kind === "upstream_failed") {
      return {
        ok: false, code: "FRONT_GATE_UPSTREAM_FAILED", channel: "git_push",
        reason: normalizeSafeErrorCode(prep.reason, "git_upstream_failed"),
      };
    }
    const finding: FrontGateFinding = {
      category: prep.kind === "disallowed_ref" ? "git_disallowed_ref" : "git_invalid_bundle",
      location: prep.location, allowable: false,
    };
    const fp = computeCanonicalFingerprint({
      channel: "git_push", projectId: input.projectId, branch: input.branch,
      bundleSha: computeCanonicalFingerprint(bundleRes.bytes.toString("base64")),
    });
    const saved = hooks.recordBlockAndNotify({
      caller, channel: "git_push", action: "push_branch", projectId: input.projectId,
      targetSummary: summarizePushTarget(repo.githubRepo, input.branch),
      contentFingerprint: fp, findings: [finding],
    });
    return buildBlockedPushOutput({ input, saved });
  }

  try {
    return await finalizePreparedPush({
      options, hooks, protectedBranches: params.protectedBranches, caller, input, githubRepo: repo.githubRepo, prepared: prep.prepared,
    });
  } finally {
    await prep.prepared.cleanup();
  }
}
