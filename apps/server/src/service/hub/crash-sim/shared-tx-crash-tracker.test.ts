import { expect, it } from "vitest";
import {
  CommitCrashController,
  SharedTxCrashTracker,
  SimulatedProcessKillError,
} from "./shared-tx-crash-tracker.ts";

it("collapses nested runSyncTx calls into a single top-level commit", () => {
  const controller = new CommitCrashController();
  const committedSites: string[] = [];
  const tracker = new SharedTxCrashTracker(controller, {
    onBeforeCommit: (site) => {
      committedSites.push(site);
      return committedSites.length;
    },
  });

  const observedDepths: number[] = [];
  const out = tracker.runSyncTx(
    (work) => work(),
    () => {
      observedDepths.push(tracker.txDepth);
      tracker.recordWrite("outer_before");
      const inner = tracker.runSyncTx(
        (work) => work(),
        () => {
          observedDepths.push(tracker.txDepth);
          tracker.recordWrite("inner_write");
          return "ok";
        },
      );
      observedDepths.push(tracker.txDepth);
      tracker.recordWrite("outer_after");
      return inner;
    },
  );

  expect(out).toBe("ok");
  expect(observedDepths).toEqual([1, 2, 1]);
  expect(tracker.txDepth).toBe(0);
  expect(tracker.commitCount).toBe(1);
  expect(committedSites).toEqual(["runSyncTx"]);
});

it("does not commit or fire armed kills when top-level runSyncTx rolls back, and preserves outer commit on caught inner rollback", () => {
  const controller = new CommitCrashController();
  let rollbacks = 0;
  const tracker = new SharedTxCrashTracker(controller, {
    onTopLevelRollback: () => { rollbacks += 1; },
  });

  controller.armAfterCommits(1);
  expect(() => {
    tracker.runSyncTx(
      (work) => work(),
      () => {
        tracker.recordWrite("will_rollback");
        throw new Error("boom");
      },
    );
  }).toThrow("boom");

  expect(tracker.txDepth).toBe(0);
  expect(tracker.commitCount).toBe(0);
  expect(rollbacks).toBe(1);
  expect(controller.totalKillsTriggered).toBe(0);

  // Caught inner savepoint failure should NOT trigger top-level rollback; outer commit still fires armed kill.
  expect(() => {
    tracker.runSyncTx(
      (work) => { work(); },
      () => {
        try {
          tracker.runSyncTx(
            (work) => work(),
            () => { throw new Error("inner_fail"); },
          );
        } catch (err: unknown) {
          if (!(err instanceof Error) || err.message !== "inner_fail") throw err;
        }
        tracker.recordWrite("outer_recovers");
      },
    );
  }).toThrow(SimulatedProcessKillError);

  expect(tracker.txDepth).toBe(0);
  expect(tracker.commitCount).toBe(1);
  expect(rollbacks).toBe(1);
  expect(controller.totalKillsTriggered).toBe(1);
});

it("invokes onCommitKilled with commitSeq when standalone write triggers SimulatedProcessKillError", () => {
  const controller = new CommitCrashController();
  const killedSeqs: number[] = [];
  let seq = 10;
  const tracker = new SharedTxCrashTracker(controller, {
    onBeforeCommit: () => {
      seq += 1;
      return seq;
    },
    onCommitKilled: (commitSeq) => {
      killedSeqs.push(commitSeq);
    },
  });

  tracker.recordWrite("unarmed_write");
  expect(tracker.commitCount).toBe(1);
  expect(killedSeqs).toEqual([]);

  controller.armAfterCommits(1);
  expect(() => {
    tracker.recordWrite("armed_write");
  }).toThrow(SimulatedProcessKillError);
  expect(tracker.commitCount).toBe(2);
  expect(tracker.txDepth).toBe(0);
  expect(killedSeqs).toEqual([12]);
});
