import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createSqliteStoreBundle } from "../../adapters/sqlite-store-bundle.ts";
import { IsolationStatusTracker } from "./isolation-status.ts";

const tempDirs: string[] = [];

function makeTempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "orca-iso-store-"));
  tempDirs.push(dir);
  return join(dir, "state.sqlite");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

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
    tracker.setStatuses(
      [
        {
          machineCode: "m2",
          machineLabel: "orca-ai",
          state: "self_check_failed",
          checkedAt: "2026-12-07T12:01:00.000Z",
          failedChecks: [
            { checkCode: "owner_home_access" },
            {
              checkCode: "loopback_firewall_bypass",
              params: { port: 47130, networkFamily: "ipv4" },
            },
          ],
          dispatchHalted: true,
        },
      ],
      "2026-12-07T12:01:00.000Z",
    );
    expect(tracker.getSnapshot("2026-12-07T12:01:05.000Z").overallState).toBe(
      "self_check_failed",
    );

    tracker.updateMachineStatus(
      {
        machineCode: "m2",
        machineLabel: "orca-ai",
        state: "isolated",
        checkedAt: "2026-12-07T12:02:00.000Z",
        failedChecks: [],
        dispatchHalted: false,
      },
      "2026-12-07T12:02:00.000Z",
    );
    expect(tracker.getSnapshot("2026-12-07T12:02:05.000Z").overallState).toBe(
      "isolated",
    );
  });

  it("persists machine isolation self_check_failed state to SQLite and restores it across reopen", () => {
    const dbFile = makeTempDbPath();
    const bundle1 = createSqliteStoreBundle({ dbFile, backupsDir: "" });
    const tracker1 = new IsolationStatusTracker({ store: bundle1.frontGateStore });

    expect(tracker1.getSnapshot("2026-12-07T12:00:00.000Z").overallState).toBe(
      "no_ai_account",
    );

    tracker1.setStatuses(
      [
        {
          machineCode: "m2",
          machineLabel: "orca-ai",
          state: "self_check_failed",
          checkedAt: "2026-12-07T12:05:00.000Z",
          failedChecks: [
            { checkCode: "owner_home_access" },
            {
              checkCode: "ai_account_write_credentials",
              params: { credentialSource: "gh_auth" },
            },
          ],
          dispatchHalted: true,
        },
      ],
      "2026-12-07T12:05:00.000Z",
    );
    bundle1.store.close();

    const bundle2 = createSqliteStoreBundle({ dbFile, backupsDir: "" });
    try {
      const tracker2 = new IsolationStatusTracker({ store: bundle2.frontGateStore });
      const restored = tracker2.getSnapshot("2026-12-07T12:06:00.000Z");
      expect(restored.overallState).toBe("self_check_failed");
      expect(restored.machines).toEqual([
        {
          machineCode: "m2",
          machineLabel: "orca-ai",
          state: "self_check_failed",
          checkedAt: "2026-12-07T12:05:00.000Z",
          failedChecks: [
            { checkCode: "owner_home_access" },
            {
              checkCode: "ai_account_write_credentials",
              params: { credentialSource: "gh_auth" },
            },
          ],
          dispatchHalted: true,
        },
      ]);
    } finally {
      bundle2.store.close();
    }
  });
