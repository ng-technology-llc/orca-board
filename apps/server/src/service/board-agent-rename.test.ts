import {
  AgentIdSchema,
  deriveRemoteProjectId,
  MachineCodeSchema,
  ProjectIdSchema,
  TerminalIdSchema,
  type ProjectSummary,
} from "@orca-board/contract";
import { expect, it } from "vitest";
import { fakeHcExecResult } from "../adapters/herdr-exec-test-fixture.ts";
import type {
  HerdrClientHandlers,
  HerdrClientPort,
  HerdrSetTerminalLabelsParams,
  HerdrTerminal,
} from "../adapters/herdr-types.ts";
import { createNoopLogger } from "../adapters/logger.ts";
import type { ProjectResolverPort } from "../adapters/project-resolver.ts";
import { createSqliteStore, type StoragePort } from "../adapters/sqlite-store.ts";
import { ORCA_NAME_LABEL } from "./board-helpers.ts";
import { createBoardService, type BoardService } from "./board-service.ts";
import { createBoardEventBus } from "./event-bus.ts";

const AGENT_ID = AgentIdSchema.parse("m1:t1");

function terminal(): HerdrTerminal {
  return {
    address: "t1",
    name: "t1",
    parent: null,
    labels: {},
    argv: ["claude"],
    cwd: "/repo/demo",
    state: "live",
    created_ms: Date.parse("2026-12-09T08:00:00.000Z"),
    title: "",
    turn: 2,
    reported: true,
    status: { state: "done", app: "claude-code", msg: "Done" },
    status_ms: Date.parse("2026-12-09T08:00:05.000Z"),
    foreground: null,
  };
}

/** A herdr-core whose label write is held until the test lets it answer, with the terminal as it was when asked. */
class HeldWriteClient implements HerdrClientPort {
  handlers: HerdrClientHandlers | null = null;
  release: (() => void) | null = null;
  private readonly snapshotTerminal = terminal();

  async start(handlers: HerdrClientHandlers): Promise<void> {
    this.handlers = handlers;
    await handlers.onSnapshot({ source: "initial", seq: 1, terminals: [this.snapshotTerminal], machines: [] });
  }
  listTerminals() { return Promise.resolve({ terminals: [this.snapshotTerminal], hidden_finished: 0, machines: [] }); }
  listMachines() { return Promise.resolve([]); }
  execOnMachine() { return Promise.resolve(fakeHcExecResult({ ms: 1 })); }
  isConnected(): boolean { return true; }
  close(): Promise<void> { return Promise.resolve(); }
  setTerminalLabels(params: HerdrSetTerminalLabelsParams): Promise<HerdrTerminal> {
    const stale: HerdrTerminal = { ...this.snapshotTerminal, labels: { ...params.labels } };
    return new Promise((resolve) => {
      this.release = () => { resolve(stale); };
    });
  }
}

function repoResolver(): ProjectResolverPort {
  const repoId = deriveRemoteProjectId("git@github.com:org/demo.git");
  if (repoId === null) throw new Error("invalid repo url");
  return {
    // A real resolver reads the repository, so it never answers within the same turn.
    resolveProject: () => new Promise<ProjectSummary>((resolve) => {
      setImmediate(() => { resolve({ kind: "remote_repo", id: repoId, machineCode: null, name: "demo" }); });
    }),
    lookupRemoteRepo: (projectId) => Promise.resolve(projectId === repoId ? "github.com/org/demo" : null),
    clearCache(): void {
      // no-op
    },
  };
}

function rename(svc: BoardService, name: string) {
  if (svc.renameAgent === undefined) throw new Error("renameAgent missing");
  return svc.renameAgent(AGENT_ID, name);
}

async function boot(seed?: (store: StoragePort) => void, options = { start: true }) {
  const herdr = new HeldWriteClient();
  const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
  seed?.(store);
  const svc = createBoardService({
    herdrClient: herdr,
    projectResolver: repoResolver(),
    store,
    eventBus: createBoardEventBus({ store, retentionMaxEvents: 100, retentionMaxHours: 24 }),
    logger: createNoopLogger(),
    activityThrottleMs: 100,
    crashedAgentRetentionHours: 24,
    machinePollIntervalMs: 60_000,
  });
  if (options.start) await svc.start();
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  const stop = async () => { await svc.stop(); store.close(); };
  return { herdr, svc, flush, stop };
}

it("rename keeps what arrived while the label write was in flight (a new turn is not rolled back)", async () => {
  const { herdr, svc, flush, stop } = await boot();
  const renamed = rename(svc, "修登录页");
  await flush();
  await herdr.handlers?.onEvent({ seq: 2, type: "turn", terminal: "t1", data: { turn: 3 } });
  herdr.release?.();
  const result = await renamed;
  expect(result.ok).toBe(true);
  const summary = svc.getAgentRuntime(AGENT_ID)?.summary;
  expect(summary?.customName).toBe("修登录页");
  expect(summary?.turnSeq).toBe(3);
  await stop();
});

it("rename does not bring back a terminal that was removed while the label write was in flight", async () => {
  const { herdr, svc, flush, stop } = await boot();
  const renamed = rename(svc, "修登录页");
  await flush();
  await herdr.handlers?.onEvent({ seq: 2, type: "removed", terminal: "t1", data: null });
  herdr.release?.();
  const result = await renamed;
  expect(result).toMatchObject({ ok: false, code: "AGENT_NOT_FOUND" });
  expect(svc.getAgentRuntime(AGENT_ID)).toBeNull();
  await stop();
});

it("an empty name clears orca.name from the board's entry", async () => {
  const { herdr, svc, flush, stop } = await boot();
  const first = rename(svc, "named");
  await flush();
  herdr.release?.();
  await first;
  const cleared = rename(svc, "");
  await flush();
  herdr.release?.();
  await cleared;
  const summary = svc.getAgentRuntime(AGENT_ID)?.summary;
  expect(summary?.customName ?? null).toBeNull();
  expect(summary?.defaultFolderName).toBe("demo");
  expect(ORCA_NAME_LABEL).toBe("orca.name");
  await stop();
});

it("renaming a restored crash record on this computer says the conversation is gone, not that a computer is unreachable", async () => {
  const crashedId = AgentIdSchema.parse("m1:t7");
  const { svc, stop } = await boot((store) => {
    store.upsertAgentRecord({
      agentId: crashedId,
      terminalId: TerminalIdSchema.parse("m1:t7"),
      machineCode: MachineCodeSchema.parse("m1"),
      provider: "claude_code",
      crashedAt: new Date().toISOString(),
      crashExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      lastProjectId: ProjectIdSchema.parse("local:m1:aaaaaaaaaaaaaaaa"),
      lastProjectKind: "local",
      lastProjectName: "demo",
      lastName: null,
      updatedAt: new Date().toISOString(),
    });
  }, { start: false });
  // After a restart and before herdr-core's first list, the record is all the board has.
  expect(svc.getAgentRuntime(crashedId)?.hcAddress).toBeNull();
  const result = await svc.renameAgent?.(crashedId, "修登录页");
  expect(result).toMatchObject({ ok: false, code: "AGENT_NOT_FOUND" });
  await stop();
});

it("stop() returns only after a rename in flight has reached the board", async () => {
  const { herdr, svc, flush, stop } = await boot();
  const renamed = rename(svc, "修登录页");
  await flush();
  let nameWhenStopped: string | null | undefined;
  const stopped = stop().then(() => {
    nameWhenStopped = svc.getAgentRuntime(AGENT_ID)?.summary.customName;
  });
  await flush();
  herdr.release?.();
  await stopped;
  expect(nameWhenStopped).toBe("修登录页");
  await renamed;
});
