import { deriveRemoteProjectId } from "@orca-board/contract";
import { expect, it } from "vitest";
import { createSqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import { releaseScopeLockAndFindPromotable, tryAcquireScopeLock } from "./scope-lock-queue.ts";

const PROJECT_ID = deriveRemoteProjectId("https://github.com/ng-technology-llc/orca-board.git") ?? "";
const TS = "2026-12-07T18:00:00Z";

it("queues overlapping work groups and promotes them in FIFO order on lock release", () => {
  const { store } = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "/tmp/unused" });
  try {
    store.hub.createWorkGroup({
      workGroupId: "m1:wg-1", projectId: PROJECT_ID, issueNumber: 1, track: "fast_track",
      state: "executing", preHaltState: null, queueHalted: false, haltedReason: null, archivedAt: null, updatedAt: TS,
    });
    store.fastLane.saveWorkGroupSpec({
      workGroupId: "m1:wg-1", projectId: PROJECT_ID, issueNumber: 1, title: "WG 1",
      goal: "g", nonGoals: "ng", verificationCriteria: "vc", allowedPaths: ["apps/board/src/row.tsx"],
      isBugFix: false, tokenBudgetLimit: 1_000_000, allowUnisolatedFallback: false,
      escalatedFromFastTrack: false, escalationReason: null, scopeLocked: false, scopeRevision: 1,
      createdAt: TS, updatedAt: TS,
    });
    expect(
      tryAcquireScopeLock({
        hubStore: store.hub, fastLaneStore: store.fastLane, projectId: PROJECT_ID,
        workGroupId: "m1:wg-1", allowedPaths: ["apps/board/src/row.tsx"], nowIso: TS,
      }),
    ).toEqual({ acquired: true, queuedBehindWorkGroupIds: [] });

    store.hub.createWorkGroup({
      workGroupId: "m1:wg-2", projectId: PROJECT_ID, issueNumber: 2, track: "fast_track",
      state: "awaiting_scope_lock", preHaltState: null, queueHalted: false, haltedReason: null, archivedAt: null, updatedAt: TS,
    });
    store.fastLane.saveWorkGroupSpec({
      workGroupId: "m1:wg-2", projectId: PROJECT_ID, issueNumber: 2, title: "WG 2",
      goal: "g", nonGoals: "ng", verificationCriteria: "vc", allowedPaths: ["apps/board/src/**"],
      isBugFix: false, tokenBudgetLimit: 1_000_000, allowUnisolatedFallback: false,
      escalatedFromFastTrack: false, escalationReason: null, scopeLocked: false, scopeRevision: 1,
      createdAt: "2026-12-07T18:01:00Z", updatedAt: "2026-12-07T18:01:00Z",
    });
    const blocked = tryAcquireScopeLock({
      hubStore: store.hub, fastLaneStore: store.fastLane, projectId: PROJECT_ID,
      workGroupId: "m1:wg-2", allowedPaths: ["apps/board/src/**"], nowIso: TS,
    });
    expect(blocked).toEqual({ acquired: false, queuedBehindWorkGroupIds: ["m1:wg-1"] });

    const promoted = releaseScopeLockAndFindPromotable({
      hubStore: store.hub, fastLaneStore: store.fastLane, projectId: PROJECT_ID,
      workGroupId: "m1:wg-1", nowIso: "2026-12-07T18:02:00Z",
    });
    expect(promoted).toEqual([{ workGroupId: "m1:wg-2", issueNumber: 2 }]);
    expect(store.fastLane.getWorkGroupSpec("m1:wg-2")?.scopeLocked).toBe(true);
  } finally {
    store.close();
  }
});
