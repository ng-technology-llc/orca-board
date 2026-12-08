import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentIdSchema,
  RemoteRepoProjectIdSchema,
  RoleInstanceSchema,
  type AgentSummary,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import type {
  HerdrClientHandlers,
  HerdrClientPort,
  HerdrMachineView,
  HerdrTerminal,
} from "../adapters/herdr-types.ts";
import { createNoopLogger } from "../adapters/logger.ts";
import type { ProjectResolverPort } from "../adapters/project-resolver.ts";
import type { UpsertRoleInstanceRecordInput } from "../adapters/sqlite-role-runtime.ts";
import { createSqliteStore, type StoragePort } from "../adapters/sqlite-store.ts";
import { createBoardService } from "./board-service.ts";
import { createBoardEventBus } from "./event-bus.ts";

const tempDirs: string[] = [];
const REPO_ID = RemoteRepoProjectIdSchema.parse("repo:777777777777777777777777");

function makeDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "orca-board-iso-unit-"));
  tempDirs.push(dir);
  return join(dir, "state.sqlite");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

class FakeHerdr implements HerdrClientPort {
  machines: HerdrMachineView[] = [];
  terminals: HerdrTerminal[] = [];
  async start(handlers: HerdrClientHandlers): Promise<void> {
    await handlers.onSnapshot({
      source: "initial",
      seq: 1,
      terminals: this.terminals,
      machines: this.machines,
    });
  }
  listTerminals() {
    return Promise.resolve({ terminals: this.terminals, hidden_finished: 0, machines: this.machines });
  }
  listMachines() {
    return Promise.resolve(this.machines);
  }
  execOnMachine() {
    return Promise.resolve({ code: 0, signal: null, stdout: "", stderr: "", truncated: false, timed_out: false, ms: 1 });
  }
  isConnected(): boolean {
    return true;
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
}

function makeTerminal(overrides: Partial<HerdrTerminal>): HerdrTerminal {
  return {
    address: "t1",
    name: "agent",
    labels: {},
    argv: ["claude"],
    cwd: "/repo/alpha",
    state: "live",
    created_ms: Date.parse("2026-12-07T10:00:00.000Z"),
    title: "",
    turn: 1,
    reported: true,
    status: { state: "working", app: "claude-code", msg: "Working" },
    status_ms: Date.parse("2026-12-07T10:00:00.000Z"),
    foreground: null,
    ...overrides,
  };
}

function createFakeResolver(): ProjectResolverPort {
  return {
    resolveProject: () =>
      Promise.resolve({ id: REPO_ID, kind: "remote_repo", machineCode: null, name: "alpha" }),
    clearCache: () => undefined,
  };
}

function createTestBoard(store: StoragePort, herdr: FakeHerdr, nowIso: string) {
  const now = () => new Date(nowIso);
  const eventBus = createBoardEventBus({
    store,
    retentionMaxEvents: 500,
    retentionMaxHours: 24,
    now,
  });
  return createBoardService({
    store,
    herdrClient: herdr,
    projectResolver: createFakeResolver(),
    eventBus,
    logger: createNoopLogger(),
    activityThrottleMs: 400,
    crashedAgentRetentionHours: 24,
    machinePollIntervalMs: 60_000,
    now,
  });
}

function findAgent(agents: readonly AgentSummary[], id: string): AgentSummary | undefined {
  return agents.find((a) => a.id === id);
}

it("enforces fail-closed isolation on non-m1 unlabeled/invalid terminals and allows m1 ai_account", async () => {
  const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
  const herdr = new FakeHerdr();
  herdr.machines = [
    { name: "orca-ai", target: "via", id: "hc-m2", host: "ai-box", session: "s2", version: "1.0.0", state: "connected" },
    { name: "remote-box", target: "via", id: "hc-m3", host: "remote", session: "s3", version: "1.0.0", state: "connected" },
  ];
  herdr.terminals = [
    makeTerminal({ address: "t1", name: "m1-manual", labels: {} }),
    makeTerminal({ address: "t5", name: "m1-isolated", labels: { "orca.isolation": "ai_account" } }),
    makeTerminal({ address: "orca-ai/t2", name: "m2-isolated", labels: { "orca.isolation": "ai_account" } }),
    makeTerminal({ address: "remote-box/t4", name: "m3-unlabeled", labels: {} }),
    makeTerminal({ address: "remote-box/t6", name: "m3-invalid-label", labels: { "orca.isolation": "bogus_mode" } }),
  ];

  const board = createTestBoard(store, herdr, "2026-12-07T10:05:00.000Z");
  await board.start();

  const agents = board.listAgents({ kind: "owner" }).projects.flatMap((p) => p.agents);
  expect(findAgent(agents, "m1:t1")?.isolationMode).toBe("owner_account_manual");
  expect(findAgent(agents, "m1:t5")?.isolationMode).toBe("ai_account");
  expect(findAgent(agents, "m2:t2")?.isolationMode).toBe("ai_account");
  expect(findAgent(agents, "m3:t4")?.isolationMode).toBe("owner_account_manual");
  expect(findAgent(agents, "m3:t6")?.isolationMode).toBe("owner_account_manual");

  await board.stop();
  store.close();
});

function makeDegradedRoleRecord(): UpsertRoleInstanceRecordInput {
  return {
    roleInstance: RoleInstanceSchema.parse({
      roleInstanceId: "rol:degraded001", agentId: "m2:t9", terminalId: "m2:t9",
      machineCode: "m2", isolationMode: "owner_account_degraded", projectId: REPO_ID,
      role: "liaison", workGroupId: null, issueNumber: null, provider: "claude_code",
      configuredModel: "claude-opus-4-6", verifiedModel: "claude-opus-4-6",
      modelVerificationStatus: "matched", accountSlot: null, singleProviderFallback: false,
      lifecycleState: "running", wakeCount: 0, maxWakeCount: 3, bypassTurnCount: 0,
      maxBypassTurnCount: 10, startedAt: "2026-12-07T10:00:00.000Z", stoppedAt: null,
    }),
    roleSlotKey: `liaison:${REPO_ID}`, configuredModelRaw: "claude-opus-4-6",
    stagedLocation: "remote", stagedMachineName: "remote-box",
    stagedDirPath: "/tmp/staged", logFilePath: null, stopFailureFilePath: null,
    updatedAt: "2026-12-07T10:00:00.000Z",
  };
}

it("restores crashed degraded role isolationMode from hub_role_instances across store reopen without agent_records copy", async () => {
  const dbFile = makeDbPath();
  const store1 = createSqliteStore({ dbFile, backupsDir: "" });
  const herdr1 = new FakeHerdr();
  herdr1.machines = [
    { name: "remote-box", target: "via", id: "hc-m2", host: "remote", session: "s2", version: "1.0.0", state: "connected" },
  ];
  herdr1.terminals = [
    makeTerminal({
      address: "remote-box/t9", name: "degraded-remote", labels: {},
      state: "finished", exit_code: 1,
      status: { state: "error", app: "claude-code", msg: "Process crashed" },
    }),
  ];
  store1.roleRuntime.upsertRoleInstance(makeDegradedRoleRecord());

  const board1 = createTestBoard(store1, herdr1, "2026-12-07T10:01:00.000Z");
  await board1.start();
  const crashedBefore = findAgent(board1.listAgents({ kind: "owner" }).projects.flatMap((p) => p.agents), "m2:t9");
  expect(crashedBefore?.status).toBe("error");
  expect(crashedBefore?.isolationMode).toBe("owner_account_degraded");
  await board1.stop();
  store1.close();

  const store2 = createSqliteStore({ dbFile, backupsDir: "" });
  const herdr2 = new FakeHerdr();
  herdr2.machines = [
    { name: "remote-box", target: "via", id: "hc-m2", host: "remote", session: "s2", version: "1.0.0", state: "unreachable" },
  ];
  herdr2.terminals = [];

  const board2 = createTestBoard(store2, herdr2, "2026-12-07T10:02:00.000Z");
  await board2.start();
  const restored = findAgent(board2.listAgents({ kind: "owner" }).projects.flatMap((p) => p.agents), AgentIdSchema.parse("m2:t9"));
  expect(restored?.status).toBe("error");
  expect(restored?.isolationMode).toBe("owner_account_degraded");
  await board2.stop();
  store2.close();
});
