import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentIdSchema, MachineCodeSchema, RemoteRepoProjectIdSchema,
  RoleInstanceIdSchema, RoleInstanceSchema, TerminalIdSchema, WorkGroupIdSchema,
  type RoleInstance, type RoleInstanceId, type WorkGroupId,
} from "@orca-board/contract";
import { afterEach, describe, expect, it } from "vitest";
import { createSqliteStore } from "./sqlite-store.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function makeSampleInstance(roleInstanceId: RoleInstanceId, workGroupId: WorkGroupId): RoleInstance {
  return RoleInstanceSchema.parse({
    roleInstanceId,
    agentId: AgentIdSchema.parse("m1:term-1"),
    terminalId: TerminalIdSchema.parse("m1:term-1"),
    machineCode: MachineCodeSchema.parse("m1"),
    isolationMode: "owner_account_degraded",
    projectId: RemoteRepoProjectIdSchema.parse("repo:0123456789abcdef01234567"),
    role: "worker",
    workGroupId,
    issueNumber: 110,
    provider: "agy",
    configuredModel: "gemini-4-neon-high",
    verifiedModel: null,
    modelVerificationStatus: "pending",
    accountSlot: 13,
    singleProviderFallback: false,
    lifecycleState: "running",
    wakeCount: 0,
    maxWakeCount: 30,
    bypassTurnCount: 0,
    maxBypassTurnCount: 3,
    startedAt: "2026-12-07T15:00:00.000Z",
    stoppedAt: null,
  });
}

describe("SqliteRoleRuntimeRepo persistence across restarts", () => {
  it("persists role instances, model verification updates, and fallback blacklist slots across reopen", () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-role-db-"));
    tempDirs.push(dir);
    const dbFile = join(dir, "orca.sqlite");
    const backupsDir = join(dir, "backups");
    const workGroupId = WorkGroupIdSchema.parse("m1:wg-110");
    const roleInstanceId = RoleInstanceIdSchema.parse("rol:abcdef012345");

    const store1 = createSqliteStore({ dbFile, backupsDir });
    store1.roleRuntime.upsertRoleInstance({
      roleInstance: makeSampleInstance(roleInstanceId, workGroupId),
      roleSlotKey: `${workGroupId}:worker:110`,
      configuredModelRaw: "Gemini 4 Neon (High)",
      stagedLocation: "local",
      stagedMachineName: null,
      stagedDirPath: join(dir, "staged"),
      logFilePath: join(dir, "staged", "agy.log"),
      stopFailureFilePath: null,
      updatedAt: "2026-12-07T15:00:00.000Z",
    });
    store1.roleRuntime.recordAccountFallbackBlacklist({
      scopeKey: `wg:${workGroupId}`, provider: "agy", accountSlot: 13,
      expectedModel: "claude-sonnet-4-6", actualModel: "gemini-4-neon-high",
      blacklistedAt: "2026-12-07T15:01:00.000Z",
    });
    store1.roleRuntime.updateRoleVerification({
      roleInstanceId, status: "mismatched", verifiedModel: "gemini-4-neon-low",
      updatedAt: "2026-12-07T15:01:00.000Z",
    });
    store1.close();

    const store2 = createSqliteStore({ dbFile, backupsDir });
    const reloaded = store2.roleRuntime.getRoleInstance(roleInstanceId);
    expect(reloaded?.roleInstance.modelVerificationStatus).toBe("mismatched");
    expect(reloaded?.roleInstance.verifiedModel).toBe("gemini-4-neon-low");
    expect(reloaded?.roleInstance.isolationMode).toBe("owner_account_degraded");
    expect(store2.roleRuntime.listBlacklistedAccountSlots({ provider: "agy", scopeKey: `wg:${workGroupId}` })).toEqual([13]);

    store2.roleRuntime.updateRoleLifecycle({
      roleInstanceId, lifecycleState: "stopped", stoppedAt: "2026-12-07T15:02:00.000Z",
      updatedAt: "2026-12-07T15:02:00.000Z",
    });
    expect(store2.roleRuntime.listRoleInstances(false)).toHaveLength(0);
    expect(store2.roleRuntime.listRoleInstances(true)).toHaveLength(1);
    store2.close();
  });
});
