import { expect, it } from "vitest";
import { createSqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import {
  CommitCrashController,
  SharedTxCrashTracker,
  SimulatedProcessKillError,
  wrapHubStoreWithCrashHook,
} from "../hub-sim-crash-store.ts";
import { SIM_IDS } from "../hub-sim-env.ts";

const T0 = "2026-12-09T10:00:00.000Z";
const T1 = "2026-12-09T10:01:00.000Z";
const BLACKLIST_SCOPE = "scope:241";

/**
 * Three different storage ports on ONE SQLite connection (the real store bundle):
 * `store.hub` and `stateWriter` go through the crash wrapper; `store.roleRuntime` is attached
 * to the very same tracker by reporting each single write statement via `tracker.recordWrite`.
 */
function openThreeTrackedPorts() {
  const bundle = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "" });
  const controller = new CommitCrashController();
  const wrapped = wrapHubStoreWithCrashHook(
    { hubStore: bundle.store.hub, stateWriter: bundle.stateWriter },
    controller,
  );
  const tracker = wrapped.tracker;
  const rawRoleRuntime = bundle.store.roleRuntime;
  const roleRuntime = {
    recordAccountFallbackBlacklist(entry: Parameters<typeof rawRoleRuntime.recordAccountFallbackBlacklist>[0]): void {
      rawRoleRuntime.recordAccountFallbackBlacklist(entry);
      tracker.recordWrite("roleRuntime.recordAccountFallbackBlacklist");
    },
  };
  const workGroup = wrapped.hubStore.createWorkGroup({
    workGroupId: SIM_IDS.wg1, projectId: SIM_IDS.projectId, issueNumber: 101, track: "full",
    state: "executing", preHaltState: null, queueHalted: false, haltedReason: null,
    archivedAt: null, updatedAt: T0,
  });
  return {
    controller, tracker, workGroup, roleRuntime,
    hubStore: wrapped.hubStore,
    stateWriter: wrapped.stateWriter,
    rawHub: bundle.store.hub,
    listBlacklistedSlots: () => rawRoleRuntime.listBlacklistedAccountSlots({ provider: "claude_code", scopeKey: BLACKLIST_SCOPE }),
    close: () => { bundle.store.close(); },
  };
}

function blacklistEntry(accountSlot: number) {
  return {
    scopeKey: BLACKLIST_SCOPE, provider: "claude_code" as const, accountSlot,
    expectedModel: "model-expected", actualModel: "model-actual", blacklistedAt: T1,
  };
}

it("#241 1③ writing 3 different storage ports inside one runSyncTx bumps the SharedTxCrashTracker commit count by exactly 1", () => {
  const env = openThreeTrackedPorts();
  try {
    expect(env.tracker).toBeInstanceOf(SharedTxCrashTracker);
    const before = env.tracker.commitCount;
    const depthsInsideTx: number[] = [];
    env.hubStore.runSyncTx(() => {
      env.hubStore.createSubTask({
        workGroupId: SIM_IDS.wg1, issueNumber: 101, projectId: SIM_IDS.projectId, state: "working",
        preHaltState: null, prNumber: null, headSha: null, haltedReason: null, updatedAt: T1,
      });
      depthsInsideTx.push(env.tracker.txDepth);
      env.stateWriter.updateWorkGroup({ ...env.workGroup, state: "awaiting_audit", updatedAt: T1 });
      depthsInsideTx.push(env.tracker.txDepth);
      env.roleRuntime.recordAccountFallbackBlacklist(blacklistEntry(3));
      depthsInsideTx.push(env.tracker.txDepth);
    });
    expect(env.tracker.commitCount - before).toBe(1);
    expect(depthsInsideTx.every((depth) => depth > 0)).toBe(true);
    expect(env.tracker.txDepth).toBe(0);
    expect(env.rawHub.getSubTask(SIM_IDS.wg1, 101)?.state).toBe("working");
    expect(env.rawHub.getWorkGroup(SIM_IDS.wg1)?.state).toBe("awaiting_audit");
    expect(env.listBlacklistedSlots()).toEqual([3]);
  } finally {
    env.close();
  }
});

it("#241 1③ with a kill armed for the next commit, the 3 in-tx port writes never fire it; it fires once, after runSyncTx", () => {
  const env = openThreeTrackedPorts();
  try {
    const reached: string[] = [];
    env.controller.armAfterCommits(1);
    expect(() => {
      env.hubStore.runSyncTx(() => {
        env.hubStore.ensureLiaison({
          projectId: SIM_IDS.projectId, state: "active", preHaltState: null,
          queueHalted: false, haltedReason: null, updatedAt: T1,
        });
        reached.push("store.hub");
        env.stateWriter.setWorkGroupQueueHalted(SIM_IDS.wg1, true, "sim_241_halt", T1);
        reached.push("stateWriter");
        env.roleRuntime.recordAccountFallbackBlacklist(blacklistEntry(4));
        reached.push("store.roleRuntime");
      });
    }).toThrow(SimulatedProcessKillError);
    expect(reached).toEqual(["store.hub", "stateWriter", "store.roleRuntime"]);
    expect(env.controller.totalKillsTriggered).toBe(1);
    expect(env.tracker.txDepth).toBe(0);
  } finally {
    env.close();
  }
});

it("#241 1③ a single write statement on any of the 3 ports outside a transaction throws SimulatedProcessKillError immediately at txDepth === 0", () => {
  const env = openThreeTrackedPorts();
  try {
    const standaloneWrites: readonly (readonly [string, () => void])[] = [
      ["store.hub", () => {
        env.hubStore.createSubTask({
          workGroupId: SIM_IDS.wg1, issueNumber: 102, projectId: SIM_IDS.projectId, state: "queued",
          preHaltState: null, prNumber: null, headSha: null, haltedReason: null, updatedAt: T1,
        });
      }],
      ["stateWriter", () => { env.stateWriter.setWorkGroupQueueHalted(SIM_IDS.wg1, true, "sim_241_halt", T1); }],
      ["store.roleRuntime", () => { env.roleRuntime.recordAccountFallbackBlacklist(blacklistEntry(5)); }],
    ];
    const outcomes = standaloneWrites.map(([port, write]) => {
      env.controller.armAfterCommits(1);
      const depthBefore = env.tracker.txDepth;
      let thrown: unknown = null;
      try {
        write();
      } catch (err: unknown) {
        thrown = err;
      }
      return { port, depthBefore, killed: thrown instanceof SimulatedProcessKillError, depthAfter: env.tracker.txDepth };
    });
    expect(outcomes).toEqual(standaloneWrites.map(([port]) => ({ port, depthBefore: 0, killed: true, depthAfter: 0 })));
    expect(env.controller.totalKillsTriggered).toBe(3);
  } finally {
    env.close();
  }
});
