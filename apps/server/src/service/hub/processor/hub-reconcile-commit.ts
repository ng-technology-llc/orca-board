import type { AgentId, HubAlert, HubTriggerEvent } from "@orca-board/contract";
import type { HubStateWritePort } from "../../../adapters/sqlite-hub-state-writer.ts";
import type { HubRuleLayer, HubStoragePort, StoredHubRole } from "../../../adapters/sqlite-hub-types.ts";
import {
  appendManagedRoleLostEventInTx,
  ensureSlotStuckAlarmInTx,
  transitionRolePhaseInTx,
} from "../hub-role-state.ts";
import type { HubTestSabotage } from "../hub-service-types.ts";
import type {
  HubGitHubWorkItemSnapshot,
  HubHerdrTerminalSnapshot,
  HubLimitsConfig,
  HubTransitionRule,
} from "../hub-types.ts";
import type { SyncStepContext } from "./hub-processor-rules.ts";
import { applyTurnAdvanceInTx } from "./hub-watermark-processor.ts";

function pickGitHubTrigger(item: HubGitHubWorkItemSnapshot): HubTriggerEvent | null {
  if (item.prMerged) return "pr_merged";
  if (item.ciStatus === "passed") return "ci_passed";
  if (item.ciStatus === "failed") return "ci_failed";
  return null;
}

function resolveGitHubItemLayer(
  hubStore: HubStoragePort,
  item: HubGitHubWorkItemSnapshot,
  trigger: HubTriggerEvent,
): HubRuleLayer {
  if (item.layer !== undefined) return item.layer;
  const st = hubStore.getSubTask(item.workGroupId, item.issueNumber);
  if (st !== null && st.state !== "merged") {
    if (trigger === "ci_passed" || trigger === "ci_failed") return "sub_task";
    if (trigger === "pr_merged") {
      const track = hubStore.getWorkGroup(item.workGroupId)?.track;
      if (track === "fast_track" || st.state === "awaiting_merge") return "sub_task";
    }
  }
  return "work_group";
}

function appendGitHubSnapshotEventsInTx(
  hubStore: HubStoragePort,
  items: readonly HubGitHubWorkItemSnapshot[],
  nowIso: string,
): void {
  for (const item of items) {
    const trigger = pickGitHubTrigger(item);
    if (trigger === null) continue;
    const prPart = item.prNumber !== null ? String(item.prNumber) : "no-pr";
    const shaPart = item.headSha ?? "no-sha";
    const subjectKey = `${prPart}:${shaPart}`;
    const layer = resolveGitHubItemLayer(hubStore, item, trigger);
    const sourceKey = `gh:${layer}:${trigger}:${item.workGroupId}:${String(item.issueNumber)}:${subjectKey}`;
    hubStore.appendEvent({
      eventId: sourceKey, sourceKey, queueKey: `wg:${item.workGroupId}`, layer,
      triggerEvent: trigger, projectId: item.projectId, workGroupId: item.workGroupId,
      issueNumber: item.issueNumber, subjectKey,
      payload: {
        source: "github_reconcile", prNumber: item.prNumber, headSha: item.headSha,
        ciStatus: item.ciStatus, prMerged: item.prMerged,
      },
      createdAt: nowIso,
    });
  }
}

function recordLostRoleInTx(
  hubStore: HubStoragePort,
  role: StoredHubRole,
  snapshotSeq: number,
  nowIso: string,
): void {
  if (role.desiredState !== "running") {
    transitionRolePhaseInTx({
      hubStore, role, confirmedState: "stopped", activeHubTurn: false, forceResetRetries: true, nowIso,
    });
    return;
  }
  const lost = transitionRolePhaseInTx({
    hubStore, role, confirmedState: "lost", activeHubTurn: false, forceResetRetries: true, nowIso,
  });
  hubStore.cancelAlarmsForSlot(role.roleSlotKey, nowIso);
  appendManagedRoleLostEventInTx({
    hubStore, role: lost, dedupKey: `snap:${String(snapshotSeq)}`, nowIso,
  });
}

function reconcileRolesAgainstTerminalsInTx(
  ctx: SyncStepContext,
  terminals: readonly HubHerdrTerminalSnapshot[],
  snapshotSeq: number,
  keptSlotKeySet: ReadonlySet<string>,
): void {
  const byAgent = new Map<AgentId, HubHerdrTerminalSnapshot>();
  for (const t of terminals) {
    byAgent.set(t.agentId, t);
    ctx.hubStore.upsertTerminalWatermark(
      {
        agentId: t.agentId, terminalId: t.terminalId, status: t.status,
        busy: t.busy, alive: t.alive, lastSeq: snapshotSeq,
        lastTurn: t.turn, statusChangedAtMs: t.statusChangedAtMs, updatedAt: ctx.nowIso,
      },
      true,
    );
  }
  for (const role of ctx.hubStore.listRoles()) {
    if (role.agentId === null) continue;
    const snap = byAgent.get(role.agentId);
    if (snap === undefined || !snap.alive || snap.status === "error") {
      recordLostRoleInTx(ctx.hubStore, role, snapshotSeq, ctx.nowIso);
      continue;
    }
    const needsHealthyReset =
      role.confirmedState !== "running" ||
      role.actionRetryCount > 0 ||
      role.nextActionRetryAt !== null;
    const current = needsHealthyReset
      ? transitionRolePhaseInTx({
          hubStore: ctx.hubStore, role, confirmedState: "running", forceResetRetries: true, nowIso: ctx.nowIso,
        })
      : role;
    const afterTurn = applyTurnAdvanceInTx(ctx, current, snap.turn, snap.statusChangedAtMs, false);
    if ((snap.status === "idle" || snap.status === "new_reply") && afterTurn.activeHubTurn && afterTurn.expectedHubTurns === 0) {
      ctx.hubStore.upsertRole({ ...afterTurn, activeHubTurn: false, updatedAt: ctx.nowIso });
    }
    if (keptSlotKeySet.has(role.roleSlotKey) && afterTurn.desiredState === "running" && afterTurn.trippedReason === null) {
      ensureSlotStuckAlarmInTx({
        hubStore: ctx.hubStore, role: afterTurn, stuckAlarmMs: ctx.limits.stuckAlarmMs,
        nowDate: new Date(ctx.nowIso),
      });
    }
  }
}

export function commitReconcileBaselineInTx(params: {
  readonly hubStore: HubStoragePort;
  readonly stateWriter: HubStateWritePort;
  readonly rules: readonly HubTransitionRule[];
  readonly limits: HubLimitsConfig;
  readonly round: number;
  readonly snapshotSeq: number;
  readonly terminals: readonly HubHerdrTerminalSnapshot[];
  readonly githubItems: readonly HubGitHubWorkItemSnapshot[];
  readonly nowIso: string;
  readonly keptRoleSlotKeys?: readonly string[];
  readonly testSabotage?: HubTestSabotage;
}): { readonly skippedStaleWatermarks: number; readonly emittedAlerts: readonly HubAlert[] } {
  const emittedAlerts: HubAlert[] = [];
  const keptSlotKeySet = new Set(params.keptRoleSlotKeys ?? []);
  const skippedStaleWatermarks = params.hubStore.runSyncTx(() => {
    reconcileRolesAgainstTerminalsInTx(
      { hubStore: params.hubStore, stateWriter: params.stateWriter, rules: params.rules, limits: params.limits, nowIso: params.nowIso, emittedAlerts },
      params.terminals,
      params.snapshotSeq,
      keptSlotKeySet,
    );
    if (params.testSabotage?.abandonProbeOnFailure !== true) {
      params.hubStore.resetArmedAlarmProbeRetries(params.nowIso);
    }
    appendGitHubSnapshotEventsInTx(params.hubStore, params.githubItems, params.nowIso);
    const skipped = params.hubStore.skipWatermarksUpToSeq(params.snapshotSeq);
    params.hubStore.completeReconcileRound(params.round, params.snapshotSeq, params.nowIso);
    return skipped;
  });
  return { skippedStaleWatermarks, emittedAlerts };
}
