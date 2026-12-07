import { DatabaseSync } from "node:sqlite";
import { ProjectIdSchema, WorkGroupIdSchema } from "@orca-board/contract";
import { expect, it } from "vitest";
import { HubEntityAlreadyExistsError } from "./sqlite-hub-state-writer.ts";
import { createSqliteHubBundle } from "./sqlite-hub-store.ts";
import { runSqliteMigrations } from "./sqlite-migrations.ts";

const PROJECT_1 = ProjectIdSchema.parse("local:m1:0123456789abcdef");
const WG_1 = WorkGroupIdSchema.parse("m1:wg-state-writer-1");
const NOW_1 = "2026-12-07T10:00:00.000Z";
const NOW_2 = "2026-12-07T11:00:00.000Z";

function openMigratedMemoryDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  runSqliteMigrations({ db, dbFile: ":memory:", backupsDir: "" });
  return db;
}

it("rejects duplicate work_group and sub_task creation without overwriting existing rows", () => {
  const db = openMigratedMemoryDb();
  try {
    const { hubStore, stateWriter } = createSqliteHubBundle(db);
    const createdWg = hubStore.createWorkGroup({
      workGroupId: WG_1, projectId: PROJECT_1, issueNumber: 101, track: "full",
      state: "executing", preHaltState: null, queueHalted: false, haltedReason: null,
      archivedAt: null, updatedAt: NOW_1,
    });
    expect(createdWg.state).toBe("executing");
    stateWriter.updateWorkGroup({ ...createdWg, state: "halted", preHaltState: "executing", haltedReason: "rework_limit", updatedAt: NOW_2 });

    expect(() => {
      hubStore.createWorkGroup({
        workGroupId: WG_1, projectId: PROJECT_1, issueNumber: 101, track: "full",
        state: "awaiting_plan", preHaltState: null, queueHalted: false, haltedReason: null,
        archivedAt: null, updatedAt: NOW_2,
      });
    }).toThrow(HubEntityAlreadyExistsError);
    expect(hubStore.getWorkGroup(WG_1)?.state).toBe("halted");
    expect(hubStore.getWorkGroup(WG_1)?.haltedReason).toBe("rework_limit");

    const createdSt = hubStore.createSubTask({
      workGroupId: WG_1, issueNumber: 101, projectId: PROJECT_1, state: "working",
      preHaltState: null, prNumber: 55, headSha: "abc123", haltedReason: null, updatedAt: NOW_1,
    });
    expect(createdSt.state).toBe("working");
    stateWriter.updateSubTask({ ...createdSt, state: "awaiting_ci", updatedAt: NOW_2 });

    expect(() => {
      hubStore.createSubTask({
        workGroupId: WG_1, issueNumber: 101, projectId: PROJECT_1, state: "queued",
        preHaltState: null, prNumber: null, headSha: null, haltedReason: null, updatedAt: NOW_2,
      });
    }).toThrow(HubEntityAlreadyExistsError);
    expect(hubStore.getSubTask(WG_1, 101)?.state).toBe("awaiting_ci");
    expect(hubStore.getSubTask(WG_1, 101)?.prNumber).toBe(55);
  } finally {
    db.close();
  }
});

it("ensureLiaison inserts once and preserves existing persistent liaison row unchanged on restart", () => {
  const db = openMigratedMemoryDb();
  try {
    const { hubStore, stateWriter } = createSqliteHubBundle(db);
    const initial = hubStore.ensureLiaison({
      projectId: PROJECT_1, state: "active", preHaltState: null,
      queueHalted: false, haltedReason: null, updatedAt: NOW_1,
    });
    expect(initial.state).toBe("active");

    stateWriter.saveLiaison({
      projectId: PROJECT_1, state: "halted", preHaltState: "active",
      queueHalted: true, haltedReason: "rework_limit", updatedAt: NOW_2,
    });

    const afterRestart = hubStore.ensureLiaison({
      projectId: PROJECT_1, state: "active", preHaltState: null,
      queueHalted: false, haltedReason: null, updatedAt: "2026-12-07T12:00:00.000Z",
    });
    expect(afterRestart).toEqual({
      projectId: PROJECT_1, state: "halted", stateEpoch: 1, preHaltState: "active",
      queueHalted: true, haltedReason: "rework_limit", updatedAt: NOW_2,
    });
  } finally {
    db.close();
  }
});

it("shares one sync transaction runner across hubStore and stateWriter so both commit or roll back atomically", () => {
  const db = openMigratedMemoryDb();
  try {
    const { hubStore, stateWriter } = createSqliteHubBundle(db);
    hubStore.createWorkGroup({
      workGroupId: WG_1, projectId: PROJECT_1, issueNumber: 101, track: "full",
      state: "executing", preHaltState: null, queueHalted: false, haltedReason: null,
      archivedAt: null, updatedAt: NOW_1,
    });

    // Rollback across hubStore.runSyncTx reverts BOTH hubStore event append AND stateWriter state update
    expect(() => {
      hubStore.runSyncTx(() => {
        hubStore.appendEvent({
          eventId: "ev:rollback-1", sourceKey: null, queueKey: `wg:${WG_1}`,
          layer: "work_group", triggerEvent: "ci_passed", projectId: PROJECT_1,
          workGroupId: WG_1, issueNumber: 101, subjectKey: "1:sha", payload: {}, createdAt: NOW_2,
        });
        const wg = hubStore.getWorkGroup(WG_1);
        if (wg !== null) stateWriter.updateWorkGroup({ ...wg, state: "awaiting_audit", updatedAt: NOW_2 });
        throw new Error("boom_rollback");
      });
    }).toThrow("boom_rollback");
    expect(hubStore.listEventsByStatus("pending")).toHaveLength(0);
    expect(hubStore.getWorkGroup(WG_1)?.state).toBe("executing");

    // Nested stateWriter.runSyncTx inside hubStore.runSyncTx uses SAVEPOINT and commits atomically
    hubStore.runSyncTx(() => {
      hubStore.appendEvent({
        eventId: "ev:commit-1", sourceKey: null, queueKey: `wg:${WG_1}`,
        layer: "work_group", triggerEvent: "ci_passed", projectId: PROJECT_1,
        workGroupId: WG_1, issueNumber: 101, subjectKey: "1:sha", payload: {}, createdAt: NOW_2,
      });
      stateWriter.runSyncTx(() => {
        const wg = hubStore.getWorkGroup(WG_1);
        if (wg !== null) stateWriter.updateWorkGroup({ ...wg, state: "awaiting_audit", updatedAt: NOW_2 });
      });
    });
    expect(hubStore.listEventsByStatus("pending")).toHaveLength(1);
    expect(hubStore.getWorkGroup(WG_1)?.state).toBe("awaiting_audit");
  } finally {
    db.close();
  }
});
