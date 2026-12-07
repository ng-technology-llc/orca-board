import { ProjectIdSchema, WorkGroupIdSchema } from "@orca-board/contract";
import { expect, it } from "vitest";
import { createSqliteStoreBundle } from "./sqlite-store-bundle.ts";

const PROJECT_BUNDLE = ProjectIdSchema.parse("local:m1:fedcba9876543210");
const WG_BUNDLE = WorkGroupIdSchema.parse("m1:wg-bundle-tx-1");
const TS_INIT = "2026-12-07T12:00:00.000Z";
const TS_NEXT = "2026-12-07T12:05:00.000Z";

function makeBundleEvent(eventId: string, triggerEvent: "ci_failed" | "ci_passed") {
  return {
    eventId,
    sourceKey: null,
    queueKey: `wg:${WG_BUNDLE}`,
    layer: "work_group" as const,
    triggerEvent,
    projectId: PROJECT_BUNDLE,
    workGroupId: WG_BUNDLE,
    issueNumber: 202,
    subjectKey: `pr202:${eventId}`,
    payload: {},
    createdAt: TS_NEXT,
  };
}

it("createSqliteStoreBundle wires store.hub and stateWriter onto one shared runSyncTx (atomic commit and rollback)", () => {
  const { store, stateWriter } = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "" });
  try {
    const initial = store.hub.createWorkGroup({
      workGroupId: WG_BUNDLE, projectId: PROJECT_BUNDLE, issueNumber: 202, track: "fast_track",
      state: "executing", preHaltState: null, queueHalted: false, haltedReason: null,
      archivedAt: null, updatedAt: TS_INIT,
    });

    // Throwing inside store.hub.runSyncTx rolls back BOTH hub event append and stateWriter update
    expect(() => {
      store.hub.runSyncTx(() => {
        store.hub.appendEvent(makeBundleEvent("ev:bundle-abort", "ci_failed"));
        stateWriter.updateWorkGroup({
          ...initial, state: "halted", preHaltState: "executing",
          queueHalted: true, haltedReason: "rework_limit", updatedAt: TS_NEXT,
        });
        throw new Error("bundle_tx_abort");
      });
    }).toThrow("bundle_tx_abort");
    expect(store.hub.listEventsByStatus("pending")).toHaveLength(0);
    expect(store.hub.getWorkGroup(WG_BUNDLE)?.state).toBe("executing");
    expect(store.hub.getWorkGroup(WG_BUNDLE)?.queueHalted).toBe(false);

    // Committing across store.hub.runSyncTx + nested stateWriter.runSyncTx persists both atomically
    store.hub.runSyncTx(() => {
      store.hub.appendEvent(makeBundleEvent("ev:bundle-commit", "ci_passed"));
      stateWriter.runSyncTx(() => {
        stateWriter.updateWorkGroup({ ...initial, state: "awaiting_audit", updatedAt: TS_NEXT });
      });
    });
    expect(store.hub.listEventsByStatus("pending").map((ev) => ev.eventId)).toEqual(["ev:bundle-commit"]);
    expect(store.hub.getWorkGroup(WG_BUNDLE)?.state).toBe("awaiting_audit");
  } finally {
    store.close();
  }
});
