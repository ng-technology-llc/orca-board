import type { AgentId, HubAlert, HubTriggerEvent } from "@orca-board/contract";
import type { ServerLogger } from "../../adapters/logger.ts";
import type { HubStateWritePort } from "../../adapters/sqlite-hub-state-writer.ts";
import type { HubRuleLayer, HubStoragePort, StoredHubRole } from "../../adapters/sqlite-hub-types.ts";
import { isSimulatedKillError, withTimeout } from "./hub-executor-actions.ts";
import type { SyncStepContext } from "./hub-processor-rules.ts";
import { appendManagedRoleLostEventInTx, confirmWakeDeliveredInTx, transitionRolePhaseInTx } from "./hub-role-state.ts";
import type {
  HubExternalSnapshotPort,
  HubGitHubWorkItemSnapshot,
  HubHerdrTerminalSnapshot,
  HubLimitsConfig,
  HubRoleRuntimePort,
  HubTransitionRule,
} from "./hub-types.ts";
import { applyTurnAdvanceInTx } from "./hub-watermark-processor.ts";

export function fetchHerdrSnapshotWithTimeout(
  port: HubExternalSnapshotPort,
  timeoutMs: number,
): Promise<{ readonly seq: number; readonly terminals: readonly HubHerdrTerminalSnapshot[] }> {
  return withTimeout(port.fetchHerdrSnapshot(), timeoutMs, "herdr-core snapshot");
}

export async function fetchGitHubSnapshotSafely(
  port: HubExternalSnapshotPort,
  timeoutMs: number,
): Promise<{ readonly ok: boolean; readonly items: readonly HubGitHubWorkItemSnapshot[]; readonly error: string | null }> {
  try {
    const items = await withTimeout(port.fetchGitHubSnapshot(), timeoutMs, "GitHub snapshot");
    return { ok: true, items, error: null };
  } catch (err: unknown) {
    return { ok: false, items: [], error: err instanceof Error ? err.message : String(err) };
  }
}

async function settleSingleWakeGroup(params: {
  readonly hubStore: HubStoragePort;
  readonly runtime: HubRoleRuntimePort;
  readonly logger: ServerLogger;
  readonly nowDate: Date;
  readonly roleSlotKey: string;
  readonly wakeId: string;
  readonly isSent: boolean;
  readonly targetAgentId: AgentId | null;
  readonly skipConfirmWakeRead?: boolean;
}): Promise<number> {
  const nowIso = params.nowDate.toISOString();
  const role = params.hubStore.getRole(params.roleSlotKey);
  const agentChanged = params.targetAgentId !== null && role?.agentId !== params.targetAgentId;
  const checkAgentId = params.targetAgentId ?? role?.agentId ?? null;
  if (checkAgentId === null) {
    return params.hubStore.rollbackDispatchingWake({
      roleSlotKey: params.roleSlotKey, wakeId: params.wakeId, nowIso, nextRetryAt: null,
      includeSent: true, resetRetries: true,
    });
  }
  const targetAlive = params.runtime.getAgentRuntimeSnapshot(checkAgentId) !== null;
  const staleTarget = role === null || agentChanged || role.confirmedState === "lost" || !targetAlive;
  try {
    const readConfirmed = params.skipConfirmWakeRead === true
      ? true
      : await params.runtime.confirmWakeRead({ agentId: checkAgentId, wakeId: params.wakeId });
    if (readConfirmed) {
      return confirmWakeDeliveredInTx({
        hubStore: params.hubStore, roleSlotKey: params.roleSlotKey, wakeId: params.wakeId, nowDate: params.nowDate,
      });
    }
    if (!params.isSent || staleTarget) {
      return params.hubStore.rollbackDispatchingWake({
        roleSlotKey: params.roleSlotKey, wakeId: params.wakeId, nowIso, nextRetryAt: null,
        includeSent: true, resetRetries: staleTarget,
      });
    }
    return 0;
  } catch (err: unknown) {
    if (isSimulatedKillError(err)) throw err;
    params.logger.warn("hub_reconcile_confirm_wake_read_failed", {
      roleSlotKey: params.roleSlotKey, wakeId: params.wakeId, error: err,
    });
    return 0;
  }
}

export async function settleDispatchingWakesViaConversation(params: {
  readonly hubStore: HubStoragePort;
  readonly runtime: HubRoleRuntimePort;
  readonly logger: ServerLogger;
  readonly nowDate: Date;
  readonly skipConfirmWakeRead?: boolean;
}): Promise<number> {
  const dispatching = params.hubStore.listDispatchingInbox();
  if (dispatching.length === 0) return 0;

  const grouped = new Map<string, { readonly roleSlotKey: string; readonly wakeId: string; readonly isSent: boolean; readonly targetAgentId: AgentId | null }>();
  for (const msg of dispatching) {
    if (msg.wakeId === null) continue;
    const prev = grouped.get(msg.wakeId);
    grouped.set(msg.wakeId, {
      roleSlotKey: msg.roleSlotKey, wakeId: msg.wakeId,
      isSent: (prev?.isSent ?? false) || msg.status === "sent",
      targetAgentId: prev?.targetAgentId ?? msg.targetAgentId,
    });
  }

  let settled = 0;
  for (const item of grouped.values()) {
    settled += await settleSingleWakeGroup({
      hubStore: params.hubStore, runtime: params.runtime, logger: params.logger,
      nowDate: params.nowDate, ...item,
      ...(params.skipConfirmWakeRead === true ? { skipConfirmWakeRead: true } : {}),
    });
  }
  return settled;
}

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
    if (trigger === "pr_merged" && st.state === "awaiting_merge") return "sub_task";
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
}): { readonly skippedStaleWatermarks: number; readonly emittedAlerts: readonly HubAlert[] } {
  const emittedAlerts: HubAlert[] = [];
  const skippedStaleWatermarks = params.hubStore.runSyncTx(() => {
    reconcileRolesAgainstTerminalsInTx(
      { hubStore: params.hubStore, stateWriter: params.stateWriter, rules: params.rules, limits: params.limits, nowIso: params.nowIso, emittedAlerts },
      params.terminals,
      params.snapshotSeq,
    );
    appendGitHubSnapshotEventsInTx(params.hubStore, params.githubItems, params.nowIso);
    const skipped = params.hubStore.skipWatermarksUpToSeq(params.snapshotSeq);
    params.hubStore.completeReconcileRound(params.round, params.snapshotSeq, params.nowIso);
    return skipped;
  });
  return { skippedStaleWatermarks, emittedAlerts };
}
