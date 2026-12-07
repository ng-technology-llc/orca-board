import type { AgentId, AgentSummary, RoleInstanceId } from "@orca-board/contract";
import type { AgentLifecycleEvent } from "../../board-service.ts";
import type {
  CreateHubRoleRuntimeOptions,
  QuotaFailoverOutcome,
  VerifyRoleModelOutcome,
} from "./role-runtime-types.ts";
import { cleanupStagedRoleDir } from "./role-staging.ts";

export interface RoleLifecycleCoordinatorDeps {
  readonly options: CreateHubRoleRuntimeOptions;
  readonly now: () => Date;
  readonly verifyRoleModelAfterFirstTurn: (
    roleInstanceId: RoleInstanceId,
  ) => Promise<VerifyRoleModelOutcome>;
  readonly detectRoleQuotaExhaustedSignal: (
    roleInstanceId: RoleInstanceId,
  ) => Promise<boolean>;
  readonly handleRoleQuotaExhausted: (
    roleInstanceId: RoleInstanceId,
  ) => Promise<QuotaFailoverOutcome>;
}

export class RoleLifecycleCoordinator {
  private readonly deps: RoleLifecycleCoordinatorDeps;
  private readonly inFlightChecks = new Map<RoleInstanceId, Promise<void>>();
  private readonly lastStatusByAgentId = new Map<AgentId, AgentSummary["status"]>();
  private closed = false;

  constructor(deps: RoleLifecycleCoordinatorDeps) {
    this.deps = deps;
  }

  close(): void {
    this.closed = true;
  }

  handleEvent(ev: AgentLifecycleEvent): void {
    if (this.closed) return;
    if (ev.kind === "removed") {
      this.finalizeStoppedRole(ev.agentId);
      return;
    }
    if (ev.kind === "terminal_finished") {
      this.scheduleFinishedInspection(ev.agentId);
      return;
    }
    if (ev.kind === "snapshot_reconciled") {
      this.handleSnapshotReconciled(ev.liveAgentIds);
      return;
    }
    const prevStatus = this.lastStatusByAgentId.get(ev.agentId);
    this.lastStatusByAgentId.set(ev.agentId, ev.status);
    if (ev.status === "working") return;
    const rec = this.deps.options.store.roleRuntime.getRoleInstanceByAgentId(ev.agentId);
    if (rec === null || rec.roleInstance.lifecycleState !== "running") return;
    const turnCompleted = ev.turnSeq >= 1 || prevStatus === "working";
    if (turnCompleted || ev.status === "error") {
      this.scheduleRoleCheck(rec.roleInstance.roleInstanceId, turnCompleted);
    }
  }

  private scheduleRoleCheck(roleInstanceId: RoleInstanceId, shouldVerifyModel: boolean): void {
    if (this.closed || this.inFlightChecks.has(roleInstanceId)) return;
    const task = this.runAutomaticInspection(roleInstanceId, shouldVerifyModel)
      .catch((err: unknown) => {
        this.deps.options.logger.warn("role_auto_inspection_failed", { roleInstanceId, error: err });
      })
      .finally(() => {
        this.inFlightChecks.delete(roleInstanceId);
      });
    this.inFlightChecks.set(roleInstanceId, task);
  }

  private async runAutomaticInspection(
    roleInstanceId: RoleInstanceId,
    shouldVerifyModel: boolean,
  ): Promise<void> {
    if (this.closed) return;
    const rec = this.deps.options.store.roleRuntime.getRoleInstance(roleInstanceId);
    if (rec === null || rec.roleInstance.lifecycleState !== "running") return;
    if (shouldVerifyModel && rec.roleInstance.modelVerificationStatus === "pending") {
      const outcome = await this.deps.verifyRoleModelAfterFirstTurn(roleInstanceId);
      if (outcome.status === "mismatched_restarted" || outcome.status === "mismatched_exhausted") {
        return;
      }
    }
    const latest = this.deps.options.store.roleRuntime.getRoleInstance(roleInstanceId);
    if (latest === null || latest.roleInstance.lifecycleState !== "running") return;
    if (await this.deps.detectRoleQuotaExhaustedSignal(roleInstanceId)) {
      await this.deps.handleRoleQuotaExhausted(roleInstanceId);
    }
  }

  private scheduleFinishedInspection(agentId: AgentId): void {
    const rec = this.deps.options.store.roleRuntime.getRoleInstanceByAgentId(agentId);
    if (rec === null) return;
    const state = rec.roleInstance.lifecycleState;
    if (state === "stopped" || state === "failed" || state === "replaced") return;
    const roleInstanceId = rec.roleInstance.roleInstanceId;
    const prior = this.inFlightChecks.get(roleInstanceId) ?? Promise.resolve();
    const task = prior
      .then(async () => {
        if (this.closed) return;
        const fresh = this.deps.options.store.roleRuntime.getRoleInstance(roleInstanceId);
        if (fresh === null || fresh.roleInstance.lifecycleState !== "running") return;
        if (await this.deps.detectRoleQuotaExhaustedSignal(roleInstanceId)) {
          await this.deps.handleRoleQuotaExhausted(roleInstanceId);
          return;
        }
        this.finalizeStoppedRole(agentId);
      })
      .catch((err: unknown) => {
        this.deps.options.logger.warn("role_finished_inspection_failed", { agentId, error: err });
        this.finalizeStoppedRole(agentId);
      })
      .finally(() => {
        if (this.inFlightChecks.get(roleInstanceId) === task) {
          this.inFlightChecks.delete(roleInstanceId);
        }
      });
    this.inFlightChecks.set(roleInstanceId, task);
  }

  private finalizeStoppedRole(agentId: AgentId): void {
    this.lastStatusByAgentId.delete(agentId);
    const rec = this.deps.options.store.roleRuntime.getRoleInstanceByAgentId(agentId);
    if (rec === null) return;
    const state = rec.roleInstance.lifecycleState;
    if (state === "stopped" || state === "failed" || state === "replaced") return;
    this.deps.options.authService.revokeCredentialsForAgent(agentId);
    const nowIso = this.deps.now().toISOString();
    this.deps.options.store.roleRuntime.updateRoleLifecycle({
      roleInstanceId: rec.roleInstance.roleInstanceId,
      lifecycleState: "stopped",
      stoppedAt: nowIso,
      updatedAt: nowIso,
    });
    const timeoutSec = this.deps.options.loadLiveConfig().herdr.remote_exec_timeout_seconds;
    void cleanupStagedRoleDir({
      location: rec.stagedLocation,
      machineName: rec.stagedMachineName,
      dirPath: rec.stagedDirPath,
      herdrClient: this.deps.options.herdrClient,
      timeoutSeconds: timeoutSec,
    }).catch((err: unknown) => {
      this.deps.options.logger.debug("role_staged_dir_cleanup_failed", { agentId, error: err });
    });
  }

  private handleSnapshotReconciled(liveAgentIds: ReadonlySet<AgentId>): void {
    for (const rec of this.deps.options.store.roleRuntime.listRoleInstances(false)) {
      const r = rec.roleInstance;
      if (r.lifecycleState !== "running" || !liveAgentIds.has(r.agentId)) continue;
      const runtime = this.deps.options.boardService.getAgentRuntime(r.agentId);
      if (runtime !== null && runtime.summary.status === "working") continue;
      const completedTurn = runtime === null || runtime.summary.turnSeq >= 1;
      const needVerify = r.modelVerificationStatus === "pending" && completedTurn;
      this.scheduleRoleCheck(r.roleInstanceId, needVerify);
    }
  }
}
