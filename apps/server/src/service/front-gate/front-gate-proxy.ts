import {
  GITHUB_ALLOWED_ACTIONS,
  type FrontGateBlockId,
  type FrontGateBlockedItem,
  type FrontGateChannel,
  type FrontGateFinding,
  type FrontGateFingerprint,
  type GithubProxyInput,
  type ProjectId,
  type ResearchProxyInput,
} from "@orca-board/contract";
import type { AuthenticatedCredential } from "../auth-service.ts";
import {
  computeCanonicalFingerprint,
  extractGithubWriteSections,
  isGithubReadAction,
  summarizeGithubTarget,
  summarizeResearchTarget,
} from "./front-gate-helpers.ts";
import type {
  FrontGateInternalHooks,
  FrontGateServiceOptions,
  GithubProxyServiceResult,
  ResearchProxyServiceResult,
} from "./front-gate-types.ts";
import { scrubInternalAddresses } from "./home-host-email-scanners.ts";

const ALLOWED_GH_SET: ReadonlySet<string> = new Set(GITHUB_ALLOWED_ACTIONS);

function decideWriteGate(params: {
  readonly options: FrontGateServiceOptions;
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
  const allAllowable = params.findings.every((f) => f.allowable && f.category !== "secret");
  const approved = allAllowable
    ? params.options.store.findApprovedMatch({
        channel: params.channel,
        action: params.action,
        projectId: params.projectId,
        contentFingerprint: params.contentFingerprint,
      })
    : null;
  if (approved !== null) return { proceed: true, approvedBlockId: approved.id };
  return { proceed: false, blocked: params.hooks.recordBlockAndNotify(params) };
}

export async function executeFrontGateGithubProxy(params: {
  readonly options: FrontGateServiceOptions;
  readonly hooks: FrontGateInternalHooks;
  readonly caller: AuthenticatedCredential;
  readonly input: GithubProxyInput;
}): Promise<GithubProxyServiceResult> {
  const { options, hooks, caller, input } = params;
  if (!ALLOWED_GH_SET.has(input.operation.action)) {
    return { ok: false, code: "GITHUB_ACTION_NOT_ALLOWED", action: input.operation.action };
  }
  const projectErr = hooks.checkProjectAccess(caller, input.projectId, "frontGate.githubProxy");
  if (projectErr !== null) return projectErr;
  const repo = options.store.getProjectRepo(input.projectId);
  if (repo === null) return { ok: false, code: "PROJECT_REPO_NOT_REGISTERED", projectId: input.projectId };

  if (isGithubReadAction(input.operation.action)) {
    const readRes = await options.githubCli.execute({ repo: repo.githubRepo, operation: input.operation });
    if (!readRes.ok) return { ok: false, code: "FRONT_GATE_UPSTREAM_FAILED", channel: "github_write", reason: readRes.reason };
    return { ok: true, output: { outcome: "completed", action: input.operation.action, repo: repo.githubRepo, data: readRes.data, approvedBlockId: null } };
  }

  const scanRes = await options.leakScanner.scanSections(extractGithubWriteSections(input.operation));
  if (!scanRes.ok) return { ok: false, code: "FRONT_GATE_SCANNER_UNAVAILABLE", reason: scanRes.reason };

  const fp = computeCanonicalFingerprint({ channel: "github_write", repo: repo.githubRepo, operation: input.operation });
  const decision = decideWriteGate({
    options, hooks, caller, channel: "github_write", action: input.operation.action,
    projectId: input.projectId, targetSummary: summarizeGithubTarget(repo.githubRepo, input.operation),
    contentFingerprint: fp, findings: scanRes.findings,
  });
  if (!decision.proceed) {
    return {
      ok: true,
      output: {
        outcome: "blocked", action: input.operation.action, repo: repo.githubRepo,
        blockId: decision.blocked.id, contentFingerprint: decision.blocked.contentFingerprint,
        allowable: decision.blocked.allowable, findings: decision.blocked.findings,
      },
    };
  }

  const execRes = await options.githubCli.execute({ repo: repo.githubRepo, operation: input.operation });
  if (!execRes.ok) return { ok: false, code: "FRONT_GATE_UPSTREAM_FAILED", channel: "github_write", reason: execRes.reason };
  hooks.recordAllowedAudit({
    caller, channel: "github_write", action: input.operation.action, projectId: input.projectId,
    contentFingerprint: fp, findings: scanRes.findings, approvedBlockId: decision.approvedBlockId,
  });
  return {
    ok: true,
    output: { outcome: "completed", action: input.operation.action, repo: repo.githubRepo, data: execRes.data, approvedBlockId: decision.approvedBlockId },
  };
}

export async function executeFrontGateResearchProxy(params: {
  readonly options: FrontGateServiceOptions;
  readonly hooks: FrontGateInternalHooks;
  readonly caller: AuthenticatedCredential;
  readonly input: ResearchProxyInput;
}): Promise<ResearchProxyServiceResult> {
  const { options, hooks, caller, input } = params;
  if (input.action === "search" || input.action === "get") {
    const readRes = await options.researchLibrary.execute(input);
    if (!readRes.ok) return { ok: false, code: "FRONT_GATE_UPSTREAM_FAILED", channel: "research_write", reason: readRes.reason };
    return {
      ok: true,
      output: { outcome: "completed", action: input.action, data: scrubInternalAddresses(readRes.data, options.extraPrivateHosts), approvedBlockId: null },
    };
  }

  const scanRes = await options.leakScanner.scanSections([{ location: "content", text: input.content }]);
  if (!scanRes.ok) return { ok: false, code: "FRONT_GATE_SCANNER_UNAVAILABLE", reason: scanRes.reason };

  const projectId = caller.identity.kind === "role" ? caller.identity.projectId : null;
  const fp = computeCanonicalFingerprint({
    channel: "research_write", action: input.action,
    ...(input.action === "update" ? { memoId: input.memoId } : {}), content: input.content,
  });
  const decision = decideWriteGate({
    options, hooks, caller, channel: "research_write", action: input.action,
    projectId, targetSummary: summarizeResearchTarget(input), contentFingerprint: fp, findings: scanRes.findings,
  });
  if (!decision.proceed) {
    return {
      ok: true,
      output: {
        outcome: "blocked", action: input.action, blockId: decision.blocked.id,
        contentFingerprint: decision.blocked.contentFingerprint, allowable: decision.blocked.allowable,
        findings: decision.blocked.findings,
      },
    };
  }

  const writeRes = await options.researchLibrary.execute(input);
  if (!writeRes.ok) return { ok: false, code: "FRONT_GATE_UPSTREAM_FAILED", channel: "research_write", reason: writeRes.reason };
  hooks.recordAllowedAudit({
    caller, channel: "research_write", action: input.action, projectId,
    contentFingerprint: fp, findings: scanRes.findings, approvedBlockId: decision.approvedBlockId,
  });
  return {
    ok: true,
    output: { outcome: "completed", action: input.action, data: scrubInternalAddresses(writeRes.data, options.extraPrivateHosts), approvedBlockId: decision.approvedBlockId },
  };
}
