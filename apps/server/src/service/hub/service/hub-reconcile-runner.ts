import type { HubAlert } from "@orca-board/contract";
import type { ServerLogger } from "../../../adapters/logger.ts";
import type { HubStoragePort } from "../../../adapters/sqlite-hub-types.ts";
import { withTimeout } from "../hub-executor-actions.ts";
import type { ExecutorPassResult } from "../hub-executor.ts";
import {
  fetchGitHubSnapshotSafely,
  fetchHerdrSnapshotWithTimeout,
  settleDispatchingWakesViaConversation,
} from "../hub-reconciler.ts";
import type { HubTestSabotage } from "../hub-service-types.ts";
import type {
  HubExternalSnapshotPort,
  HubGitHubWorkItemSnapshot,
  HubHerdrTerminalSnapshot,
  HubLimitsConfig,
  HubReconcileReport,
  HubRoleRuntimePort,
} from "../hub-types.ts";

export interface HubReconcileRoundDeps {
  readonly hubStore: HubStoragePort;
  readonly runtime: HubRoleRuntimePort;
  readonly externalSnapshot: HubExternalSnapshotPort;
  readonly limits: HubLimitsConfig;
  readonly logger: ServerLogger;
  readonly now: () => Date;
  readonly testSabotage?: HubTestSabotage;
  readonly isStopped: () => boolean;
  readonly getDesiredRound: () => number;
  readonly setCompletedRound: (round: number) => void;
  readonly subscribeLiveFresh: () => Promise<void>;
  readonly detachLiveSubscription: () => Promise<void>;
  readonly waitForExecutorIdle: () => Promise<void>;
  readonly commitBaselineInTx: (params: {
    readonly round: number;
    readonly snapshotSeq: number;
    readonly terminals: readonly HubHerdrTerminalSnapshot[];
    readonly githubItems: readonly HubGitHubWorkItemSnapshot[];
    readonly nowIso: string;
    readonly keptRoleSlotKeys?: readonly string[];
  }) => {
    readonly skippedStaleWatermarks: number;
    readonly emittedAlerts: readonly HubAlert[];
  };
  readonly pushBoardUpdates: (alerts: readonly HubAlert[]) => void;
  readonly runProcessingAndPush: () => Promise<number>;
  readonly runExecutorPass: () => Promise<ExecutorPassResult>;
  readonly drain: () => Promise<void>;
}

async function gatherReconcileSnapshots(deps: HubReconcileRoundDeps) {
  const timeoutMs = deps.limits.reconcileTimeoutMs;
  const slotReconcile =
    deps.runtime.reconcileSlotTerminals !== undefined
      ? await withTimeout(
          deps.runtime.reconcileSlotTerminals({
            roles: deps.hubStore.listRoles(),
            nowIso: deps.now().toISOString(),
          }),
          timeoutMs,
          "role slot terminal reconcile",
        )
      : null;
  const herdr = await fetchHerdrSnapshotWithTimeout(deps.externalSnapshot, timeoutMs);
  const settledDispatchingWakes = await settleDispatchingWakesViaConversation({
    hubStore: deps.hubStore,
    runtime: deps.runtime,
    logger: deps.logger,
    nowDate: deps.now(),
    ...(deps.testSabotage?.skipConfirmWakeRead === true ? { skipConfirmWakeRead: true } : {}),
  });
  const github = await fetchGitHubSnapshotSafely(deps.externalSnapshot, timeoutMs);
  if (!github.ok) {
    deps.logger.warn("hub_github_reconcile_degraded", { error: github.error });
  }
  return { slotReconcile, herdr, settledDispatchingWakes, github };
}

type ReconcileSnapshots = Awaited<ReturnType<typeof gatherReconcileSnapshots>>;

function buildReconcileReport(
  round: number,
  snapshots: ReconcileSnapshots,
  extras: {
    readonly skippedStaleWatermarks: number;
    readonly stoppedRoles: readonly string[];
    readonly wokenSlots: readonly string[];
  },
): HubReconcileReport {
  return {
    round,
    snapshotSeq: snapshots.herdr.seq,
    syncedTerminals: snapshots.herdr.terminals.length,
    syncedGitHubItems: snapshots.github.items.length,
    githubReconcileOk: snapshots.github.ok,
    githubError: snapshots.github.error,
    settledDispatchingWakes: snapshots.settledDispatchingWakes,
    ...extras,
  };
}

export async function executeHubReconcileRound(
  deps: HubReconcileRoundDeps,
  targetRound: number,
  detachOnFailure: boolean,
): Promise<HubReconcileReport> {
  const round = deps.getDesiredRound();
  try {
    await deps.subscribeLiveFresh();
    await deps.waitForExecutorIdle();
    const snapshots = await gatherReconcileSnapshots(deps);

    if (deps.isStopped() || deps.getDesiredRound() !== round) {
      return buildReconcileReport(targetRound, snapshots, {
        skippedStaleWatermarks: 0,
        stoppedRoles: [],
        wokenSlots: [],
      });
    }

    const committed = deps.commitBaselineInTx({
      round,
      snapshotSeq: snapshots.herdr.seq,
      terminals: snapshots.herdr.terminals,
      githubItems: snapshots.github.items,
      nowIso: deps.now().toISOString(),
      ...(snapshots.slotReconcile !== null
        ? { keptRoleSlotKeys: snapshots.slotReconcile.keptRoleSlotKeys }
        : {}),
    });
    deps.setCompletedRound(round);
    if (committed.emittedAlerts.length > 0) {
      deps.pushBoardUpdates(committed.emittedAlerts);
    }

    await deps.runProcessingAndPush();
    const pass = await deps.runExecutorPass();
    if (pass.probedAlarms.length > 0) {
      await deps.drain();
    }
    return buildReconcileReport(round, snapshots, {
      skippedStaleWatermarks: committed.skippedStaleWatermarks,
      stoppedRoles: pass.stoppedRoles,
      wokenSlots: pass.wokenSlots,
    });
  } catch (err: unknown) {
    if (detachOnFailure) {
      await deps.detachLiveSubscription();
    }
    throw err;
  }
}
