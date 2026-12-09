import {
  GITHUB_ALLOWED_ACTIONS,
  type FrontGateBlockId,
  type FrontGateBlockedItem,
  type FrontGateChannel,
  type FrontGateFinding,
  type FrontGateFingerprint,
  type GithubProxyInput,
  type GithubProxyOperation,
  type ProjectId,
  type ResearchProxyInput,
} from "@orca-board/contract";
import { CHECK_ADJUSTMENT_LABEL } from "@orca-board/leak-scan";
import type { AuthenticatedCredential } from "../auth-service.ts";
import {
  computeCanonicalFingerprint,
  extractGithubWriteSections,
  isGithubReadAction,
  normalizeSafeErrorCode,
  summarizeGithubTarget,
  summarizeResearchTarget,
} from "./front-gate-helpers.ts";
import type {
  FrontGateInternalHooks,
  FrontGateServiceError,
  FrontGateServiceOptions,
  GithubProxyServiceResult,
  ResearchProxyServiceResult,
} from "./front-gate-types.ts";
import { scrubInternalAddresses } from "./home-host-email-scanners.ts";

const ALLOWED_GH_SET: ReadonlySet<string> = new Set(GITHUB_ALLOWED_ACTIONS);

// Protected triage / ADR 0012 labels that workers are forbidden to add or remove.
const WORKER_PROTECTED_LABELS: ReadonlySet<string> = new Set([
  CHECK_ADJUSTMENT_LABEL,
  "bug",
  "ready-for-human",
  "wontfix",
  "needs-triage",
]);

function collectMutatedLabels(op: GithubProxyOperation): readonly string[] {
  if (op.action === "issue_create") return op.labels ?? [];
  if (op.action === "issue_edit" || op.action === "pr_edit") {
    return [...(op.addLabels ?? []), ...(op.removeLabels ?? [])];
  }
  return [];
}

function checkGithubRolePolicy(
  caller: AuthenticatedCredential,
  op: GithubProxyOperation,
): FrontGateServiceError | null {
  const isWorker =
    caller.identity.kind === "role" &&
    (caller.identity.role === "worker" || caller.isWorkerRole === true);
  if (!isWorker) return null;
  if (op.action === "pr_review" && op.event === "APPROVE") {
    return { ok: false, code: "GITHUB_ACTION_NOT_ALLOWED", action: "pr_review:APPROVE" };
  }
  const mutated = collectMutatedLabels(op);
  if (mutated.some((label) => WORKER_PROTECTED_LABELS.has(label.trim().toLowerCase()))) {
    return { ok: false, code: "GITHUB_ACTION_NOT_ALLOWED", action: "protected_label_mutation" };
  }
  return null;
}

function decideWriteGate(params: {
  readonly hooks: FrontGateInternalHooks;
  readonly caller: AuthenticatedCredential;
  readonly channel: FrontGateChannel;
  readonly action: string;
  readonly projectId: ProjectId | null;
  readonly targetSummary: string;
  readonly contentFingerprint: FrontGateFingerprint;
  readonly findings: readonly FrontGateFinding[];
}):
  | { readonly proceed: true; readonly approvedBlockId: FrontGateBlockId | null }
  | { readonly proceed: false; readonly blocked: FrontGateBlockedItem } {
  if (params.findings.length === 0) return { proceed: true, approvedBlockId: null };
  const approvedBlockId = params.hooks.tryConsumeApproval({
    caller: params.caller,
    channel: params.channel,
    action: params.action,
    projectId: params.projectId,
    contentFingerprint: params.contentFingerprint,
    currentFindings: params.findings,
  });
  if (approvedBlockId !== null) return { proceed: true, approvedBlockId };
  return { proceed: false, blocked: params.hooks.recordBlockAndNotify(params) };
}

export async function executeFrontGateGithubProxy(params: {
  readonly options: FrontGateServiceOptions;
  readonly hooks: FrontGateInternalHooks;
  readonly caller: AuthenticatedCredential;
  readonly input: GithubProxyInput;
}): Promise<GithubProxyServiceResult> {
  const { options, hooks, caller, input } = params;
  if (!ALLOWED_GH_SET.has(input.operation.action)) return { ok: false, code: "GITHUB_ACTION_NOT_ALLOWED", action: input.operation.action };
  const accessErr = hooks.checkOutboundAccess(caller, input.projectId, "frontGate.githubProxy") ?? checkGithubRolePolicy(caller, input.operation);
  if (accessErr !== null) return accessErr;
  const repo = options.store.getProjectRepo(input.projectId);
  if (repo === null) return { ok: false, code: "PROJECT_REPO_NOT_REGISTERED", projectId: input.projectId };

  if (isGithubReadAction(input.operation.action)) {
    const readRes = await options.githubCli.execute({ repo: repo.githubRepo, operation: input.operation });
    if (!readRes.ok) return { ok: false, code: "FRONT_GATE_UPSTREAM_FAILED", channel: "github_write", reason: normalizeSafeErrorCode(readRes.reason, "gh_upstream_failed") };
    return { ok: true, output: { outcome: "completed", action: input.operation.action, repo: repo.githubRepo, data: readRes.data, approvedBlockId: null } };
  }
  const scanRes = await options.leakScanner.scanSections(extractGithubWriteSections(input.operation));
  if (!scanRes.ok) return { ok: false, code: "FRONT_GATE_SCANNER_UNAVAILABLE", reason: normalizeSafeErrorCode(scanRes.reason, "scanner_unavailable") };
  const fp = computeCanonicalFingerprint({ channel: "github_write", repo: repo.githubRepo, operation: input.operation });
  const decision = decideWriteGate({
    hooks, caller, channel: "github_write", action: input.operation.action, projectId: input.projectId,
    targetSummary: summarizeGithubTarget(repo.githubRepo, input.operation), contentFingerprint: fp, findings: scanRes.findings,
  });
  if (!decision.proceed) {
    return {
      ok: true,
      output: {
        outcome: "blocked", action: input.operation.action, repo: repo.githubRepo, blockId: decision.blocked.id,
        contentFingerprint: decision.blocked.contentFingerprint, allowable: decision.blocked.allowable, findings: decision.blocked.findings,
      },
    };
  }
  const execRes = await options.githubCli.execute({ repo: repo.githubRepo, operation: input.operation });
  if (!execRes.ok) return { ok: false, code: "FRONT_GATE_UPSTREAM_FAILED", channel: "github_write", reason: normalizeSafeErrorCode(execRes.reason, "gh_upstream_failed") };
  hooks.recordAllowedAudit({ caller, channel: "github_write", action: input.operation.action, projectId: input.projectId, contentFingerprint: fp, findings: scanRes.findings, approvedBlockId: decision.approvedBlockId });
  return { ok: true, output: { outcome: "completed", action: input.operation.action, repo: repo.githubRepo, data: execRes.data, approvedBlockId: decision.approvedBlockId } };
}

export async function executeFrontGateResearchProxy(params: {
  readonly options: FrontGateServiceOptions;
  readonly hooks: FrontGateInternalHooks;
  readonly caller: AuthenticatedCredential;
  readonly input: ResearchProxyInput;
}): Promise<ResearchProxyServiceResult> {
  const { options, hooks, caller, input } = params;
  const projectId = caller.identity.kind === "role" ? caller.identity.projectId : null;
  const accessErr = hooks.checkOutboundAccess(caller, projectId, "frontGate.researchProxy");
  if (accessErr !== null) return accessErr;

  if (input.action === "search" || input.action === "get") {
    const readRes = await options.researchLibrary.execute(input);
    if (!readRes.ok) return { ok: false, code: "FRONT_GATE_UPSTREAM_FAILED", channel: "research_write", reason: normalizeSafeErrorCode(readRes.reason, "research_upstream_failed") };
    return { ok: true, output: { outcome: "completed", action: input.action, data: scrubInternalAddresses(readRes.data, options.extraPrivateHosts), approvedBlockId: null } };
  }
  const scanRes = await options.leakScanner.scanSections([{ location: "content", text: input.content }]);
  if (!scanRes.ok) return { ok: false, code: "FRONT_GATE_SCANNER_UNAVAILABLE", reason: normalizeSafeErrorCode(scanRes.reason, "scanner_unavailable") };
  const fp = computeCanonicalFingerprint({ channel: "research_write", action: input.action, ...(input.action === "update" ? { memoId: input.memoId } : {}), content: input.content });
  const decision = decideWriteGate({
    hooks, caller, channel: "research_write", action: input.action, projectId,
    targetSummary: summarizeResearchTarget(input), contentFingerprint: fp, findings: scanRes.findings,
  });
  if (!decision.proceed) {
    return {
      ok: true,
      output: {
        outcome: "blocked", action: input.action, blockId: decision.blocked.id,
        contentFingerprint: decision.blocked.contentFingerprint, allowable: decision.blocked.allowable, findings: decision.blocked.findings,
      },
    };
  }
  const writeRes = await options.researchLibrary.execute(input);
  if (!writeRes.ok) return { ok: false, code: "FRONT_GATE_UPSTREAM_FAILED", channel: "research_write", reason: normalizeSafeErrorCode(writeRes.reason, "research_upstream_failed") };
  hooks.recordAllowedAudit({ caller, channel: "research_write", action: input.action, projectId, contentFingerprint: fp, findings: scanRes.findings, approvedBlockId: decision.approvedBlockId });
  return { ok: true, output: { outcome: "completed", action: input.action, data: scrubInternalAddresses(writeRes.data, options.extraPrivateHosts), approvedBlockId: decision.approvedBlockId } };
}
