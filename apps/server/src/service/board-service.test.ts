import {
  AgentIdSchema,
  deriveLocalProjectId,
  deriveRemoteProjectId,
  type ProjectSummary,
  type RemoteRepoProjectId,
  type Segment5BoardEvent,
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

class FakeHerdrClient implements HerdrClientPort {
  handlers: HerdrClientHandlers | null = null;
  machines: HerdrMachineView[] = [];
  terminals: HerdrTerminal[] = [];
  connected = true;

  async start(handlers: HerdrClientHandlers): Promise<void> {
    this.handlers = handlers;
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
    name: "ai-1",
    parent: null,
    labels: {},
    argv: ["claude"],
    cwd: "/repo/shared",
    state: "live",
    created_ms: Date.parse("2026-12-06T10:00:00.000Z"),
    title: "",
    turn: 1,
    reported: true,
    status: { state: "working", app: "claude-code", msg: "Running build" },
    status_ms: Date.parse("2026-12-06T10:00:00.000Z"),
    foreground: null,
    ...overrides,
  };
}

function setupMultiMachineFixture() {
  const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
  const clock = { nowMs: Date.parse("2026-12-06T10:00:00.000Z") };
  const fakeHerdr = new FakeHerdrClient();
  const sharedRepoId: RemoteRepoProjectId | null = deriveRemoteProjectId("git@github.com:org/orca-board.git");
  if (sharedRepoId === null) throw new Error("expected valid remote project id");
  const remoteMachine: HerdrMachineView = {
    name: "box",
    target: "ssh-box",
    id: "uuid-box-1",
    host: "box-host",
    session: "default",
    version: "0.1.23",
    state: "connected",
  };
  fakeHerdr.machines = [remoteMachine];
  fakeHerdr.terminals = [
    makeTerminal({ address: "t1", name: "local-claude", cwd: "/repo/shared" }),
    makeTerminal({
      address: "box/t2",
      name: "remote-agy",
      cwd: "/repo/shared",
      status: { state: "done", app: "antigravity", msg: "Finished step 1" },
      turn: 2,
    }),
  ];
  const fakeResolver: ProjectResolverPort = {
    resolveProject: (input): Promise<ProjectSummary> =>
      Promise.resolve(
        input.cwd.includes("/repo/shared")
          ? { kind: "remote_repo", id: sharedRepoId, machineCode: null, name: "orca-board" }
          : { kind: "local", id: deriveLocalProjectId(input.machineCode, input.cwd), machineCode: input.machineCode, name: "scratch" },
      ),
    lookupRemoteRepo: (projectId) => Promise.resolve(projectId === sharedRepoId ? "github.com/org/orca-board" : null),
    clearCache(): void {
      // no-op
    },
  };
  const eventBus = createBoardEventBus({ store, retentionMaxEvents: 5000, retentionMaxHours: 24, now: () => new Date(clock.nowMs) });
  const service = createBoardService({
    herdrClient: fakeHerdr,
    projectResolver: fakeResolver,
    store,
    eventBus,
    logger: createNoopLogger(),
    activityThrottleMs: 400,
    crashedAgentRetentionHours: 24,
    machinePollIntervalMs: 60_000,
    now: () => new Date(clock.nowMs),
  });
  return { store, clock, fakeHerdr, sharedRepoId, remoteMachine, service };
}

it("merges cross-machine repos and enforces identity scope redaction", async () => {
  const { store, sharedRepoId, service } = setupMultiMachineFixture();
  await service.start();
  const ownerView = service.listAgents({ kind: "owner" });
  expect(ownerView.projects).toHaveLength(1);
  expect(ownerView.projects[0]?.id).toBe(sharedRepoId);
  expect(ownerView.projects[0]?.agents.map((a) => a.id)).toEqual(["m1:t1", "m2:t2"]);
  expect(ownerView.projects[0]?.agents[1]?.machineLabel).toBe("box");
  expect(ownerView.projects[0]?.agents[1]?.status).toBe("new_reply");

  const roleView = service.listAgents({
    kind: "role",
    role: "liaison",
    machineCode: "m1",
    projectId: sharedRepoId,
    workGroupId: null,
    issueNumber: null,
  });
  expect(roleView.projects[0]?.agents[1]?.machineLabel).toBeNull();
  expect(roleView.projects[0]?.agents[1]?.activity).toBeNull();

  const standaloneView = service.listAgents({ kind: "standalone_agent", machineCode: "m1", agentId: "m1:t1" });
  expect(standaloneView.projects[0]?.agents.map((a) => a.id)).toEqual(["m1:t1"]);
  expect(standaloneView.projects[0]?.agents[0]?.activity).toBeNull();

  await service.stop();
  store.close();
});

it("keeps remote agents on missing snapshot/unreachable, supports markRead, machine rm, and 24h crash expiry", async () => {
  const { store, clock, fakeHerdr, remoteMachine, service } = setupMultiMachineFixture();
  await service.start();

  // #66 rules 2 & 3: missed snapshot missing remote terminals MUST NOT remove them
  await fakeHerdr.handlers?.onSnapshot({
    source: "missed",
    seq: 5,
    terminals: [fakeHerdr.terminals[0] ?? makeTerminal({})],
    machines: fakeHerdr.machines,
  });
  expect(service.listAgents({ kind: "owner" }).projects[0]?.agents.map((a) => a.id)).toEqual(["m1:t1", "m2:t2"]);

  // Unreachable remote machine preserves last known status
  fakeHerdr.machines = [{ ...remoteMachine, state: "unreachable" }];
  await service.pollMachinesOnce();
  expect(service.listMachineStates()[0]?.state).toBe("unreachable");
  expect(service.listAgents({ kind: "owner" }).projects[0]?.agents.map((a) => a.id)).toEqual(["m1:t1", "m2:t2"]);

  // Mark read transitions new_reply -> idle
  expect(service.markAgentRead(AgentIdSchema.parse("m2:t2"))).toEqual({
    ok: true,
    output: { agentId: "m2:t2", readUpToTurn: 2, status: "idle", changed: true },
  });

  // Machine removed via hc machine rm clears its agents
  fakeHerdr.machines = [];
  await service.pollMachinesOnce();
  expect(service.listAgents({ kind: "owner" }).projects[0]?.agents.map((a) => a.id)).toEqual(["m1:t1"]);

  // Crash retains agent as error for 24h, then prunes
  clock.nowMs += 1000;
  await fakeHerdr.handlers?.onEvent({
    seq: 10,
    type: "finished",
    terminal: "t1",
    data: { exit_code: 137, signal: 9, reason: "killed", finished_ms: clock.nowMs },
  });
  expect(service.listAgents({ kind: "owner" }).projects[0]?.agents[0]?.status).toBe("error");
  clock.nowMs += 24 * 3600 * 1000 + 1000;
  service.pruneExpiredCrashesOnce();
  expect(service.listAgents({ kind: "owner" }).projects).toHaveLength(0);

  await service.stop();
  store.close();
});

it("throttles rapid working activity updates and never persists activity text in SQLite", async () => {
  vi.useFakeTimers();
  try {
    const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
    const fakeHerdr = new FakeHerdrClient();
    fakeHerdr.terminals = [makeTerminal({ address: "t1", status: { state: "working", app: "claude-code", msg: "msg-0" } })];
    const service = createBoardService({
      herdrClient: fakeHerdr,
      projectResolver: {
        resolveProject: (input) =>
          Promise.resolve({ kind: "local", id: deriveLocalProjectId(input.machineCode, input.cwd), machineCode: input.machineCode, name: "demo" }),
        lookupRemoteRepo: () => Promise.resolve(null),
        clearCache(): void {
          // no-op
        },
      },
      store,
      eventBus: createBoardEventBus({ store, retentionMaxEvents: 100, retentionMaxHours: 24 }),
      logger: createNoopLogger(),
      activityThrottleMs: 400,
      crashedAgentRetentionHours: 24,
      machinePollIntervalMs: 60_000,
    });
    await service.start();
    const ac = new AbortController();
    const received: Segment5BoardEvent[] = [];
    const streamTask = (async () => {
      for await (const ev of service.subscribeEvents(undefined, ac.signal)) received.push(ev);
    })();
    await vi.advanceTimersByTimeAsync(0);
    for (const msg of ["msg-1", "msg-2", "msg-3"]) {
      await fakeHerdr.handlers?.onEvent({
        seq: 2,
        type: "status",
        terminal: "t1",
        data: { status: { state: "working", app: "claude-code", msg }, reported: true },
      });
    }
    await vi.advanceTimersByTimeAsync(450);
    ac.abort();
    await streamTask;
    expect(received.filter((ev) => ev.kind === "agent_activity").map((ev) => ev.activity)).toEqual(["msg-1", "msg-3"]);
    expect(JSON.stringify(store.listBoardEventsAfter(0))).not.toContain("msg-");
    await service.stop();
    store.close();
  } finally {
    vi.useRealTimers();
  }
});
