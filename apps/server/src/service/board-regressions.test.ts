import {
  AgentIdSchema,
  deriveLocalProjectId,
  deriveRemoteProjectId,
  type ProjectSummary,
} from "@orca-board/contract";
import { expect, it, vi } from "vitest";
import { fakeHcExecResult } from "../adapters/herdr-exec-test-fixture.ts";
import type {
  HerdrClientHandlers,
  HerdrClientPort,
  HerdrMachineView,
  HerdrTerminal,
} from "../adapters/herdr-types.ts";
import { createNoopLogger } from "../adapters/logger.ts";
import type { ProjectResolverPort } from "../adapters/project-resolver.ts";
import { createSqliteStore } from "../adapters/sqlite-store.ts";
import { createBoardService } from "./board-service.ts";
import { createBoardEventBus } from "./event-bus.ts";

class ControllableHerdrClient implements HerdrClientPort {
  handlers: HerdrClientHandlers | null = null;
  machines: HerdrMachineView[] = [];
  terminals: HerdrTerminal[] = [];
  connected = true;

  async start(handlers: HerdrClientHandlers): Promise<void> {
    this.handlers = handlers;
    await handlers.onSnapshot({ source: "initial", seq: 1, terminals: this.terminals, machines: this.machines });
  }
  listTerminals() {
    return Promise.resolve({ terminals: this.terminals, hidden_finished: 0, machines: this.machines });
  }
  listMachines() {
    return Promise.resolve(this.machines);
  }
  execOnMachine() {
    return Promise.resolve(fakeHcExecResult({ ms: 5 }));
  }
  isConnected(): boolean {
    return this.connected;
  }
  close(): Promise<void> {
    this.connected = false;
    return Promise.resolve();
  }
}

function makeTerminal(overrides: Partial<HerdrTerminal>): HerdrTerminal {
  return {
    address: "t1",
    name: "agent-1",
    parent: null,
    labels: {},
    argv: ["claude"],
    cwd: "/repo/demo",
    state: "live",
    created_ms: Date.parse("2026-12-06T10:00:00.000Z"),
    title: "",
    turn: 1,
    reported: true,
    status: { state: "working", app: "claude-code", msg: "Working" },
    status_ms: Date.parse("2026-12-06T10:00:00.000Z"),
    foreground: null,
    ...overrides,
  };
}

function makeStaticResolver(): ProjectResolverPort {
  const repoId = deriveRemoteProjectId("git@github.com:org/demo.git");
  if (repoId === null) throw new Error("invalid repo url");
  return {
    resolveProject: (input): Promise<ProjectSummary> =>
      Promise.resolve(
        input.machineConnected
          ? { kind: "remote_repo", id: repoId, machineCode: null, name: "demo" }
          : { kind: "local", id: deriveLocalProjectId(input.machineCode, input.cwd), machineCode: input.machineCode, name: "demo" },
      ),
    lookupRemoteRepo: (projectId) => Promise.resolve(projectId === repoId ? "github.com/org/demo" : null),
    clearCache(): void {
      // no-op
    },
  };
}

it("emits agent_removed on restart replay for agents that exited or were hc rm'd offline (review #1)", async () => {
  const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
  const now = new Date("2026-12-06T10:00:00.000Z");
  const herdr1 = new ControllableHerdrClient();
  herdr1.terminals = [
    makeTerminal({ address: "t1", name: "a1", status: { state: "working", app: "claude-code" } }),
    makeTerminal({ address: "t2", name: "a2", status: { state: "idle", app: "claude-code" } }),
    makeTerminal({ address: "t3", name: "crashed", state: "finished", exit_code: 1, status: null, finished_ms: now.getTime(), argv: ["claude"] }),
  ];
  const svc1 = createBoardService({
    herdrClient: herdr1,
    projectResolver: makeStaticResolver(),
    store,
    eventBus: createBoardEventBus({ store, retentionMaxEvents: 5000, retentionMaxHours: 24, now: () => now }),
    logger: createNoopLogger(),
    activityThrottleMs: 100,
    crashedAgentRetentionHours: 24,
    machinePollIntervalMs: 60_000,
    now: () => now,
  });
  await svc1.start();
  const seqBeforeRestart = svc1.listAgents({ kind: "owner" }).latestSeq;
  await svc1.stop();

  const herdr2 = new ControllableHerdrClient();
  herdr2.terminals = [
    makeTerminal({ address: "t1", name: "a1", state: "finished", exit_code: 0, status: null, finished_ms: now.getTime() + 1000 }),
    makeTerminal({ address: "t2", name: "a2", status: { state: "idle", app: "claude-code" } }),
  ];
  const afterTime = () => new Date(now.getTime() + 2000);
  const svc2 = createBoardService({
    herdrClient: herdr2,
    projectResolver: makeStaticResolver(),
    store,
    eventBus: createBoardEventBus({ store, retentionMaxEvents: 5000, retentionMaxHours: 24, now: afterTime }),
    logger: createNoopLogger(),
    activityThrottleMs: 100,
    crashedAgentRetentionHours: 24,
    machinePollIntervalMs: 60_000,
    now: afterTime,
  });
  await svc2.start();

  expect(svc2.listAgents({ kind: "owner" }).projects.flatMap((p) => p.agents.map((a) => a.id))).toEqual(["m1:t2"]);
  const removedIds = store.listBoardEventsAfter(seqBeforeRestart).filter((ev) => ev.kind === "agent_removed").map((ev) => ev.agentId).sort();
  expect(removedIds).toEqual(["m1:t1", "m1:t3"]);

  await svc2.stop();
  store.close();
});

it("serializes async resolveProject so fast exit/removed never resurrects zombie agent (review #2)", async () => {
  const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
  const herdr = new ControllableHerdrClient();
  const gate: { release: (() => void) | null } = { release: null };
  const slowResolver: ProjectResolverPort = {
    resolveProject: (input) =>
      new Promise<ProjectSummary>((resolve) => {
        gate.release = () => {
          resolve({ kind: "local", id: deriveLocalProjectId(input.machineCode, input.cwd), machineCode: input.machineCode, name: "demo" });
        };
      }),
    lookupRemoteRepo: () => Promise.resolve(null),
    clearCache(): void {
      // no-op
    },
  };
  const svc = createBoardService({
    herdrClient: herdr,
    projectResolver: slowResolver,
    store,
    eventBus: createBoardEventBus({ store, retentionMaxEvents: 100, retentionMaxHours: 24 }),
    logger: createNoopLogger(),
    activityThrottleMs: 100,
    crashedAgentRetentionHours: 24,
    machinePollIntervalMs: 60_000,
  });
  await svc.start();

  const createdPromise = Promise.resolve(
    herdr.handlers?.onEvent({ seq: 2, type: "created", terminal: "t9", data: makeTerminal({ address: "t9", name: "fast-agent" }) }),
  );
  const removedPromise = Promise.resolve(
    herdr.handlers?.onEvent({ seq: 3, type: "removed", terminal: "t9", data: {} }),
  );
  await Promise.resolve();
  gate.release?.();
  await Promise.all([createdPromise, removedPromise]);

  expect(svc.listAgents({ kind: "owner" }).projects).toHaveLength(0);
  await svc.stop();
  store.close();
});

it("handles hc machine rename without deleting agents and resyncs projects on reconnect (review #3)", async () => {
  const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
  const herdr = new ControllableHerdrClient();
  const remoteV1: HerdrMachineView = {
    name: "box-old",
    target: "ssh-box",
    id: "uuid-rename-1",
    host: "box-host",
    session: "default",
    version: "0.1.23",
    state: "unreachable",
  };
  herdr.machines = [remoteV1];
  herdr.terminals = [makeTerminal({ address: "box-old/t1", name: "remote-ai", cwd: "/srv/demo", status: { state: "done", app: "claude-code" }, turn: 2 })];
  const svc = createBoardService({
    herdrClient: herdr,
    projectResolver: makeStaticResolver(),
    store,
    eventBus: createBoardEventBus({ store, retentionMaxEvents: 100, retentionMaxHours: 24 }),
    logger: createNoopLogger(),
    activityThrottleMs: 100,
    crashedAgentRetentionHours: 24,
    machinePollIntervalMs: 60_000,
  });
  await svc.start();
  expect(svc.listAgents({ kind: "owner" }).projects[0]?.kind).toBe("local");
  svc.markAgentRead(AgentIdSchema.parse("m2:t1"));

  herdr.machines = [{ ...remoteV1, name: "box-new", state: "connected" }];
  herdr.terminals = [makeTerminal({ address: "box-new/t1", name: "remote-ai", cwd: "/srv/demo", status: { state: "done", app: "claude-code" }, turn: 2 })];
  await svc.pollMachinesOnce();

  const after = svc.listAgents({ kind: "owner" });
  expect(after.projects).toHaveLength(1);
  expect(after.projects[0]?.kind).toBe("remote_repo");
  expect(after.projects[0]?.agents[0]).toMatchObject({ id: "m2:t1", machineLabel: "box-new", status: "idle" });

  await svc.stop();
  store.close();
});

it("tracks AI launched inside a pre-existing shell and re-launched after returning to shell (review2 #1)", async () => {
  vi.useFakeTimers();
  const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
  const herdr = new ControllableHerdrClient();
  const svc = createBoardService({
    herdrClient: herdr,
    projectResolver: makeStaticResolver(),
    store,
    eventBus: createBoardEventBus({ store, retentionMaxEvents: 100, retentionMaxHours: 24 }),
    logger: createNoopLogger(),
    activityThrottleMs: 100,
    crashedAgentRetentionHours: 24,
    machinePollIntervalMs: 60_000,
  });
  try {
    await svc.start();
    await herdr.handlers?.onEvent({
      seq: 2,
      type: "created",
      terminal: "t2",
      data: makeTerminal({ address: "t2", name: "shell", argv: ["bash"], status: null, reported: false, turn: 0, foreground: { pid: 10, name: "bash", argv: ["-bash"], cwd: "/repo/demo" } }),
    });
    expect(svc.listAgents({ kind: "owner" }).projects[0]?.agents).toHaveLength(0);
    expect(svc.listAgents({ kind: "owner" }).projects[0]?.terminals?.map((t) => t.id)).toEqual(["m1:t2"]);

    await herdr.handlers?.onEvent({ seq: 3, type: "foreground", terminal: "t2", data: { pid: 20, name: "claude", argv: ["claude"], cwd: "/repo/demo" } });
    await herdr.handlers?.onEvent({ seq: 4, type: "status", terminal: "t2", data: { status: { state: "working", app: "claude-code" }, reported: true, status_ms: Date.parse("2026-12-06T10:01:00.000Z") } });
    expect(svc.listAgents({ kind: "owner" }).projects[0]?.agents[0]).toMatchObject({ id: "m1:t2", provider: "claude_code", status: "working" });
    expect(svc.listAgents({ kind: "owner" }).projects[0]?.terminals).toBeUndefined();

    const seqBeforeReturn = store.getEventRetentionBounds().latestSeq;
    await herdr.handlers?.onEvent({ seq: 5, type: "status", terminal: "t2", data: { status: null, reported: true, status_ms: Date.parse("2026-12-06T10:02:00.000Z") } });
    await herdr.handlers?.onEvent({ seq: 6, type: "turn", terminal: "t2", data: { state: null, turn: 1 } });
    await herdr.handlers?.onEvent({ seq: 7, type: "foreground", terminal: "t2", data: { pid: 10, name: "bash", argv: ["-bash"], cwd: "/repo/demo" } });
    await vi.advanceTimersByTimeAsync(60);
    expect(svc.listAgents({ kind: "owner" }).projects[0]?.agents).toHaveLength(0);
    expect(svc.listAgents({ kind: "owner" }).projects[0]?.terminals?.map((t) => t.id)).toEqual(["m1:t2"]);
    expect(store.listBoardEventsAfter(seqBeforeReturn).map((ev) => ev.kind)).toEqual(["agent_removed", "terminal_upserted"]);

    await herdr.handlers?.onEvent({ seq: 8, type: "foreground", terminal: "t2", data: { pid: 30, name: "agy", argv: ["agy"], cwd: "/repo/demo" } });
    await herdr.handlers?.onEvent({ seq: 9, type: "status", terminal: "t2", data: { status: { state: "working", app: "antigravity" }, reported: true, status_ms: Date.parse("2026-12-06T10:03:00.000Z") } });
    expect(svc.listAgents({ kind: "owner" }).projects[0]?.agents[0]).toMatchObject({ id: "m1:t2", provider: "agy", status: "working" });
  } finally {
    await svc.stop();
    store.close();
    vi.useRealTimers();
  }
});
