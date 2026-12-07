import { expect, it } from "vitest";
import { createSqliteHubBundle } from "../../adapters/sqlite-hub-store.ts";
import {
  CommitCrashController,
  SimulatedProcessKillError,
  wrapHubStoreWithCrashHook,
} from "./hub-sim-crash-store.ts";
import { SIM_IDS, createClonedMigratedDb } from "./hub-sim-env.ts";

const T0 = "2026-12-07T10:00:00.000Z";
const T1 = "2026-12-07T10:01:00.000Z";

it("shares one txDepth across hubStore and stateWriter: suppresses mid-tx fires and injects kills on standalone state writes", () => {
  const db = createClonedMigratedDb();
  try {
    const controller = new CommitCrashController();
    const { hubStore, stateWriter } = wrapHubStoreWithCrashHook(createSqliteHubBundle(db), controller);
    const wg = hubStore.createWorkGroup({
      workGroupId: SIM_IDS.wg1, projectId: SIM_IDS.projectId, issueNumber: 101, track: "full",
      state: "executing", preHaltState: null, queueHalted: false, haltedReason: null,
      archivedAt: null, updatedAt: T0,
    });

    // Inside hubStore.runSyncTx, calling stateWriter.updateWorkGroup MUST NOT fire mid-tx (txDepth === 1);
    // only a single commit fires when runSyncTx finishes.
    let reachedAfterStateWrite = false;
    controller.armAfterCommits(1);
    expect(() => {
      hubStore.runSyncTx(() => {
        stateWriter.updateWorkGroup({ ...wg, state: "awaiting_audit", updatedAt: T1 });
        reachedAfterStateWrite = true;
      });
    }).toThrow(SimulatedProcessKillError);
    expect(reachedAfterStateWrite).toBe(true);
    expect(controller.totalKillsTriggered).toBe(1);

    // Outside runSyncTx, standalone stateWriter mutation MUST trigger SimulatedProcessKillError immediately.
    controller.armAfterCommits(1);
    expect(() => {
      stateWriter.setWorkGroupQueueHalted(SIM_IDS.wg1, true, "test_halt", T1);
    }).toThrow(SimulatedProcessKillError);
    expect(controller.totalKillsTriggered).toBe(2);

    // Omitting stateWriter wrap disables crash injection on standalone stateWriter writes.
    const unwrappedController = new CommitCrashController();
    const partial = wrapHubStoreWithCrashHook(createSqliteHubBundle(db), unwrappedController, {
      omitStateWriterWrap: true,
    });
    unwrappedController.armAfterCommits(1);
    partial.stateWriter.setWorkGroupQueueHalted(SIM_IDS.wg1, false, null, T1);
    expect(unwrappedController.totalKillsTriggered).toBe(0);
  } finally {
    db.close();
  }
});
