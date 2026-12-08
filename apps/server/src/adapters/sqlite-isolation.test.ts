import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IsolationStatusOutput } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { createSqliteStore } from "./sqlite-store.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

it("persists and reloads sanitized isolation status across sqlite reopen and returns null on empty db", () => {
  const dir = mkdtempSync(join(tmpdir(), "orca-iso-db-"));
  tempDirs.push(dir);
  const dbFile = join(dir, "state.sqlite");
  const backupsDir = join(dir, "backups");

  const store1 = createSqliteStore({ dbFile, backupsDir });
  expect(store1.isolation.getStatus()).toBeNull();

  const failed: IsolationStatusOutput = {
    serverTime: "2026-12-07T18:00:00.000Z",
    state: "unisolated_check_failed",
    aiAccountInstalled: true,
    selfCheckPassed: false,
    bannerRed: true,
    machineCode: "m2",
    machineLabel: "orca-ai",
    checkedAt: "2026-12-07T18:00:00.000Z",
    failedCheckName: "network_isolation",
    checks: [
      { name: "owner_loopback_port_blocked", status: "fail", code: "loopback_probe_reachable" },
      { name: "sudo_denied", status: "fail", code: "sudo_permitted" },
      { name: "owner_home_inaccessible", status: "pass", code: "blocked" },
    ],
  };
  store1.isolation.saveStatus(failed);
  store1.close();

  const store2 = createSqliteStore({ dbFile, backupsDir });
  try {
    expect(store2.isolation.getStatus()).toEqual(failed);
  } finally {
    store2.close();
  }
});
