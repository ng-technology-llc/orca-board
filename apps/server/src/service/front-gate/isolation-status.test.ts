import { describe, expect, it } from "vitest";
import { IsolationStatusTracker } from "./isolation-status.ts";

describe("IsolationStatusTracker", () => {
  it("defaults to fail-closed no_ai_account on m1 when no initial statuses are provided", () => {
    const tracker = new IsolationStatusTracker();
    const snapshot = tracker.getSnapshot("2026-12-07T12:00:00.000Z");
    expect(snapshot.overallState).toBe("no_ai_account");
    expect(snapshot.machines).toEqual([
      {
        machineCode: "m1",
        machineLabel: null,
        state: "no_ai_account",
        checkedAt: null,
        failedChecks: [],
        dispatchHalted: false,
      },
    ]);
  });

  it("transitions across self_check_failed, no_ai_account, and isolated states deterministically", () => {
    const tracker = new IsolationStatusTracker();
    tracker.setStatuses([
      {
        machineCode: "m2",
        machineLabel: "orca-ai",
        state: "self_check_failed",
        checkedAt: "2026-12-07T12:01:00.000Z",
        failedChecks: [{ checkName: "owner_home_access", summary: "home readable" }],
        dispatchHalted: true,
      },
    ]);
    expect(tracker.getSnapshot("2026-12-07T12:01:05.000Z").overallState).toBe(
      "self_check_failed",
    );

    tracker.updateMachineStatus({
      machineCode: "m2",
      machineLabel: "orca-ai",
      state: "isolated",
      checkedAt: "2026-12-07T12:02:00.000Z",
      failedChecks: [],
      dispatchHalted: false,
    });
    expect(tracker.getSnapshot("2026-12-07T12:02:05.000Z").overallState).toBe(
      "isolated",
    );
  });
});
