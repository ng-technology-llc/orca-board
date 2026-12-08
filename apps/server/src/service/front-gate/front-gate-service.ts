import { randomBytes } from "node:crypto";
import {
  FrontGateBlockIdSchema,
  LOCAL_MACHINE_CODE,
  type ApproveFrontGateBlockedInput,
  type FrontGateBlockId,
  type FrontGateBlockedItem,
  type FrontGateChannel,
  type FrontGateFinding,
  type FrontGateFingerprint,
  type GetIsolationStatusOutput,
  type GithubProxyInput,
  type ListFrontGateBlockedInput,
  type ListFrontGateBlockedOutput,
  type MachineCode,
  type MachineIsolationStatus,
  type ProjectId,
  type PushCodeInput,
  type ResearchProxyInput,
} from "@orca-board/contract";
import type { AuthenticatedCredential } from "../auth-service.ts";
import {
  formatActorLabel,
  formatActorScope,
  isFindingsSubset,
} from "./front-gate-helpers.ts";
import { executeFrontGateGithubProxy, executeFrontGateResearchProxy } from "./front-gate-proxy.ts";
import { executeFrontGatePushCode } from "./front-gate-push.ts";
import { IsolationStatusTracker } from "./isolation-status.ts";
import type {
  ApproveBlockedServiceResult,
  FrontGateInternalHooks,
  FrontGateService,
  FrontGateServiceError,
  FrontGateServiceOptions,
  GithubProxyServiceResult,
  PushCodeServiceResult,
  ResearchProxyServiceResult,
} from "./front-gate-types.ts";
import type { LeakScanResult, LeakScanSection } from "./leak-scanner.ts";

export type { FrontGateService, FrontGateServiceOptions };

function createBlockId(): FrontGateBlockId {
  return FrontGateBlockIdSchema.parse(`fgb:${randomBytes(10).toString("hex")}`);
}

function createAuditId(): string {
  return `fga:${randomBytes(10).toString("hex")}`;
}

class FrontGateServiceImpl implements FrontGateService {
  private readonly options: FrontGateServiceOptions;
  private readonly now: () => Date;
  private readonly protectedBranches: readonly string[];
  private readonly hooks: FrontGateInternalHooks;
  private readonly isolationTracker: IsolationStatusTracker;

  constructor(options: FrontGateServiceOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.protectedBranches = options.protectedBranches ?? ["main", "master"];
    this.isolationTracker = new IsolationStatusTracker({
      store: options.store,
      ...(options.initialIsolationStatuses !== undefined
        ? { initialStatuses: options.initialIsolationStatuses }
        : {}),
      nowIso: this.now().toISOString(),
    });
    this.hooks = {
      checkOutboundAccess: (caller, projectId, proc) => this.checkOutboundAccess(caller, projectId, proc),
      resolveHcMachineName: (machineCode) => this.resolveHcMachineName(machineCode),
      tryConsumeApproval: (params) => this.tryConsumeApproval(params),
      recordBlockAndNotify: (params) => this.recordBlockAndNotify(params),
      recordAllowedAudit: (params) => { this.recordAllowedAudit(params); },
    };
  }

  recordOwnerMessage(text: string): void {
    this.options.ownerQuoteMatcher.addOwnerMessage(text);
  }

  reloadOwnerMessages(messages: readonly string[]): void {
    this.options.ownerQuoteMatcher.replaceOwnerMessages(messages);
  }

  inspectOutboundText(sections: readonly LeakScanSection[]): Promise<LeakScanResult> {
    return this.options.leakScanner.scanSections(sections);
  }

  /**
   * Default-deny access policy:
   * - Owner credentials are allowed.
   * - Only project-bound `role` credentials are allowed (never `standalone_agent`).
   * - Non-owner callers can never run on the owner machine (`m1`).
   * - When `boardService` is present, a role caller MUST resolve to a live
   *   runtime bound to the exact same project (`runtime === null` fails closed).
   */
  private checkOutboundAccess(
    caller: AuthenticatedCredential,
    projectId: ProjectId | null,
    procedure: string,
  ): FrontGateServiceError | null {
    if (caller.identity.kind === "owner") return null;
    if (caller.identity.kind !== "role") {
      return { ok: false, code: "FORBIDDEN", identity: caller.identity.kind, procedure };
    }
    if (caller.identity.machineCode === LOCAL_MACHINE_CODE) {
      return { ok: false, code: "OWNER_MACHINE_FORBIDDEN_FOR_ROLE", machineCode: LOCAL_MACHINE_CODE };
    }
    if (projectId !== null && caller.identity.projectId !== projectId) {
      return { ok: false, code: "FORBIDDEN", identity: caller.identity.kind, procedure };
    }
    if (this.options.boardService !== undefined) {
      if (caller.boundAgentId === null) {
        return { ok: false, code: "FORBIDDEN", identity: caller.identity.kind, procedure };
      }
      const runtime = this.options.boardService.getAgentRuntime(caller.boundAgentId);
      if (runtime === null || runtime.summary.projectId !== caller.identity.projectId) {
        return { ok: false, code: "FORBIDDEN", identity: caller.identity.kind, procedure };
      }
    }
    return null;
  }

  private resolveHcMachineName(machineCode: MachineCode): string | null {
    if (this.options.resolveMachineHcName !== undefined) {
      return this.options.resolveMachineHcName(machineCode);
    }
    const board = this.options.boardService;
    if (board === undefined) return null;
    for (const group of board.listAgents({ kind: "owner" }).projects) {
      const hit = group.agents.find((a) => a.machineCode === machineCode);
      if (hit !== undefined && hit.machineLabel !== null) return hit.machineLabel;
    }
    return null;
  }

  private tryConsumeApproval(params: {
    readonly caller: AuthenticatedCredential;
    readonly channel: FrontGateChannel;
    readonly action: string;
    readonly projectId: ProjectId | null;
    readonly contentFingerprint: FrontGateFingerprint;
    readonly currentFindings: readonly FrontGateFinding[];
  }): FrontGateBlockId | null {
    const allAllowable = params.currentFindings.every((f) => f.allowable && f.category !== "secret");
    if (!allAllowable) return null;

    const candidates = this.options.store.findApprovedCandidates({
      channel: params.channel,
      action: params.action,
      projectId: params.projectId,
      actorScope: formatActorScope(params.caller.identity),
      contentFingerprint: params.contentFingerprint,
    });
    for (const candidate of candidates) {
      if (!isFindingsSubset(params.currentFindings, candidate.findings)) continue;
      const consumed = this.options.store.consumeApprovedItem({
        blockId: candidate.id,
        consumedAt: this.now().toISOString(),
      });
      if (consumed !== null) {
        this.options.boardService?.notifyFrontGateChanged?.(
          "consumed",
          consumed.id,
          this.options.store.countPendingBlockedItems(),
        );
        return consumed.id;
      }
    }
    return null;
  }

  private recordBlockAndNotify(params: {
    readonly caller: AuthenticatedCredential;
    readonly channel: FrontGateChannel;
    readonly action: string;
    readonly projectId: ProjectId | null;
    readonly targetSummary: string;
    readonly contentFingerprint: FrontGateFingerprint;
    readonly findings: readonly FrontGateFinding[];
  }): FrontGateBlockedItem {
    const nowIso = this.now().toISOString();
    const allowable = params.findings.every((f) => f.allowable && f.category !== "secret");
    const actorLabel = formatActorLabel(params.caller.identity);
    const saved = this.options.store.saveBlockedItem({
      id: createBlockId(), createdAt: nowIso, channel: params.channel, action: params.action,
      projectId: params.projectId, actorKind: params.caller.identity.kind, actorLabel,
      actorScope: formatActorScope(params.caller.identity),
      targetSummary: params.targetSummary, contentFingerprint: params.contentFingerprint,
      allowable, findings: params.findings,
    });
    this.options.store.appendAuditEntry({
      id: createAuditId(), eventType: "blocked", createdAt: nowIso,
      actorKind: params.caller.identity.kind, actorLabel, projectId: params.projectId,
      channel: params.channel, action: params.action,
      categories: [...new Set(params.findings.map((f) => f.category))],
      locations: params.findings.map((f) => f.location),
      contentFingerprint: params.contentFingerprint, blockId: saved.id, approvedBy: null,
    });
    this.options.logger.operation("front_gate_blocked", {
      blockId: saved.id, channel: params.channel, action: params.action,
      categories: [...new Set(params.findings.map((f) => f.category))], allowable,
    });
    this.options.boardService?.notifyFrontGateChanged?.("blocked", saved.id, this.options.store.countPendingBlockedItems());
    return saved;
  }

  private recordAllowedAudit(params: {
    readonly caller: AuthenticatedCredential;
    readonly channel: FrontGateChannel;
    readonly action: string;
    readonly projectId: ProjectId | null;
    readonly contentFingerprint: FrontGateFingerprint;
    readonly findings: readonly FrontGateFinding[];
    readonly approvedBlockId: FrontGateBlockId | null;
  }): void {
    const actorLabel = formatActorLabel(params.caller.identity);
    this.options.store.appendAuditEntry({
      id: createAuditId(),
      eventType: params.approvedBlockId !== null ? "allowed_by_approval" : "allowed_clean",
      createdAt: this.now().toISOString(),
      actorKind: params.caller.identity.kind, actorLabel, projectId: params.projectId,
      channel: params.channel, action: params.action,
      categories: [...new Set(params.findings.map((f) => f.category))],
      locations: params.findings.map((f) => f.location),
      contentFingerprint: params.contentFingerprint, blockId: params.approvedBlockId,
      approvedBy: params.approvedBlockId !== null ? "owner" : null,
    });
    this.options.logger.operation("front_gate_allowed", {
      channel: params.channel, action: params.action,
      viaApproval: params.approvedBlockId !== null, blockId: params.approvedBlockId,
    });
  }

  pushCode(caller: AuthenticatedCredential, input: PushCodeInput): Promise<PushCodeServiceResult> {
    return executeFrontGatePushCode({
      options: this.options, hooks: this.hooks, protectedBranches: this.protectedBranches, caller, input,
    });
  }

  githubProxy(caller: AuthenticatedCredential, input: GithubProxyInput): Promise<GithubProxyServiceResult> {
    return executeFrontGateGithubProxy({ options: this.options, hooks: this.hooks, caller, input });
  }

  researchProxy(caller: AuthenticatedCredential, input: ResearchProxyInput): Promise<ResearchProxyServiceResult> {
    return executeFrontGateResearchProxy({ options: this.options, hooks: this.hooks, caller, input });
  }

  listBlocked(input?: ListFrontGateBlockedInput): ListFrontGateBlockedOutput {
    return {
      serverTime: this.now().toISOString(),
      pendingCount: this.options.store.countPendingBlockedItems(),
      items: [...this.options.store.listBlockedItems({ status: input?.status ?? "pending", limit: input?.limit ?? 100 })],
    };
  }

  approveBlocked(
    caller: AuthenticatedCredential,
    input: ApproveFrontGateBlockedInput,
  ): ApproveBlockedServiceResult {
    if (caller.identity.kind !== "owner") {
      return { ok: false, code: "FORBIDDEN", identity: caller.identity.kind, procedure: "frontGate.approveBlocked" };
    }
    if (caller.origin !== "board_device") {
      return { ok: false, code: "BOARD_DEVICE_CREDENTIAL_REQUIRED", procedure: "frontGate.approveBlocked" };
    }
    const existing = this.options.store.getBlockedItem(input.blockId);
    if (existing === null) return { ok: false, code: "FRONT_GATE_BLOCK_NOT_FOUND", blockId: input.blockId };
    if (existing.contentFingerprint !== input.expectedFingerprint) {
      return { ok: false, code: "FRONT_GATE_FINGERPRINT_MISMATCH", blockId: input.blockId };
    }
    if (!existing.allowable || existing.findings.some((f) => !f.allowable || f.category === "secret")) {
      return { ok: false, code: "FRONT_GATE_APPROVAL_FORBIDDEN", blockId: input.blockId, reason: "contains_non_approvable_finding" };
    }
    if (existing.status !== "pending") {
      return { ok: false, code: "FRONT_GATE_BLOCK_ALREADY_APPROVED", blockId: input.blockId };
    }
    const approvedAt = this.now().toISOString();
    const updated = this.options.store.approveBlockedItem({ blockId: input.blockId, approvedAt });
    if (updated === null) return { ok: false, code: "FRONT_GATE_BLOCK_ALREADY_APPROVED", blockId: input.blockId };

    this.options.store.appendAuditEntry({
      id: createAuditId(), eventType: "approved", createdAt: approvedAt,
      actorKind: "owner", actorLabel: "owner", projectId: updated.projectId,
      channel: updated.channel, action: updated.action,
      categories: [...new Set(updated.findings.map((f) => f.category))],
      locations: updated.findings.map((f) => f.location),
      contentFingerprint: updated.contentFingerprint, blockId: updated.id, approvedBy: "owner",
    });
    this.options.logger.operation("front_gate_approved", { blockId: updated.id, channel: updated.channel, action: updated.action });
    this.options.boardService?.notifyFrontGateChanged?.("approved", updated.id, this.options.store.countPendingBlockedItems());
    return { ok: true, output: { item: updated } };
  }

  getIsolationStatus(): GetIsolationStatusOutput {
    return this.isolationTracker.getSnapshot(this.now().toISOString());
  }

  setIsolationStatuses(statuses: readonly MachineIsolationStatus[]): GetIsolationStatusOutput {
    const nowIso = this.now().toISOString();
    this.isolationTracker.setStatuses(statuses, nowIso);
    const snapshot = this.isolationTracker.getSnapshot(nowIso);
    this.options.logger.operation("front_gate_isolation_status_updated", { overallState: snapshot.overallState, machineCount: snapshot.machines.length });
    this.options.boardService?.notifyIsolationStatusChanged?.(snapshot.overallState);
    return snapshot;
  }

  updateMachineIsolationStatus(status: MachineIsolationStatus): GetIsolationStatusOutput {
    const nowIso = this.now().toISOString();
    this.isolationTracker.updateMachineStatus(status, nowIso);
    const snapshot = this.isolationTracker.getSnapshot(nowIso);
    this.options.logger.operation("front_gate_isolation_status_updated", { overallState: snapshot.overallState, machineCount: snapshot.machines.length });
    this.options.boardService?.notifyIsolationStatusChanged?.(snapshot.overallState);
    return snapshot;
  }
}

export function createFrontGateService(options: FrontGateServiceOptions): FrontGateService {
  return new FrontGateServiceImpl(options);
}
