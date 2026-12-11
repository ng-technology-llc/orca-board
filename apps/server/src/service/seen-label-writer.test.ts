import {
  AgentIdSchema,
  TerminalIdSchema,
  deriveRemoteProjectId,
  type ProjectSummary,
} from "@orca-board/contract";
import { expect, it, vi } from "vitest";
import { fakeHcExecResult } from "../adapters/herdr-exec-test-fixture.ts";
import type {
  HerdrClientHandlers,
  HerdrClientPort,
  HerdrMachineView,
  HerdrSetTerminalLabelsParams,
  HerdrTerminal,
} from "../adapters/herdr-types.ts";
import { createNoopLogger, type ServerLogger } from "../adapters/logger.ts";
import type { ProjectResolverPort } from "../adapters/project-resolver.ts";
import { createSqliteStore } from "../adapters/sqlite-store.ts";
import { HERDR_SEEN_LABEL, parseHerdrSeenLabel } from "./board-helpers.ts";
import { createBoardService } from "./board-service.ts";
import { createBoardEventBus } from "./event-bus.ts";
import { SeenLabelWriter } from "./seen-label-writer.ts";

class RecordingHerdrClient implements HerdrClientPort {
  handlers: HerdrClientHandlers | null = null;
  machines: HerdrMachineView[] = [];
  terminals: HerdrTerminal[] = [];
  connected = true;
  failNextLabelWrite: Error | null = null;
  readonly labelCalls: HerdrSetTerminalLabelsParams[] = [];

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
  setTerminalLabels(params: HerdrSetTerminalLabelsParams): Promise<HerdrTerminal> {
    this.labelCalls.push(params);
    if (this.failNextLabelWrite !== null) {
      const err = this.failNextLabelWrite;
      this.failNextLabelWrite = null;
      return Promise.reject(err);
    }
    const existing = this.terminals.find((t) => t.address === params.terminal);
    if (existing === undefined) return Promise.reject(new Error("not_found"));
    const updated: HerdrTerminal = { ...existing, labels: { ...existing.labels, ...params.labels } };
    this.terminals = this.terminals.map((t) => (t.address === params.terminal ? updated : t));
    return Promise.resolve(updated);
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
    name: "claude-1",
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
    ...overrides,
  };
}

function makeRepoResolver(): ProjectResolverPort {
  const repoId = deriveRemoteProjectId("git@github.com:org/demo.git");
  if (repoId === null) throw new Error("invalid repo url");
  return {
    resolveProject: () => Promise.resolve<ProjectSummary>({ kind: "remote_repo", id: repoId, machineCode: null, name: "demo" }),
    lookupRemoteRepo: (projectId) => Promise.resolve(projectId === repoId ? "github.com/org/demo" : null),
    clearCache(): void {
      // no-op
    },
  };
}

function createRecordingLogger(): { readonly logger: ServerLogger; readonly warns: { event: string; fields: Readonly<Record<string, unknown>> | undefined }[] } {
  const warns: { event: string; fields: Readonly<Record<string, unknown>> | undefined }[] = [];
  const base = createNoopLogger();
  return {
    warns,
    logger: {
      ...base,
      warn(event: string, fields?: Readonly<Record<string, unknown>>): void {
        warns.push({ event, fields });
      },
    },
  };
}

it("parses herdr.seen strictly as a safe non-negative integer", () => {
  expect(parseHerdrSeenLabel({})).toBeNull();
  expect(parseHerdrSeenLabel({ [HERDR_SEEN_LABEL]: "" })).toBeNull();
  expect(parseHerdrSeenLabel({ [HERDR_SEEN_LABEL]: "-1" })).toBeNull();
  expect(parseHerdrSeenLabel({ [HERDR_SEEN_LABEL]: "abc" })).toBeNull();
  expect(parseHerdrSeenLabel({ [HERDR_SEEN_LABEL]: "1.5" })).toBeNull();
  expect(parseHerdrSeenLabel({ [HERDR_SEEN_LABEL]: "05" })).toBe(5);
  expect(parseHerdrSeenLabel({ [HERDR_SEEN_LABEL]: "9007199254740992" })).toBeNull();
  expect(parseHerdrSeenLabel({ [HERDR_SEEN_LABEL]: "0" })).toBe(0);
  expect(parseHerdrSeenLabel({ [HERDR_SEEN_LABEL]: "42" })).toBe(42);
});

it("ignores herdr.seen on plain terminals and caps written value at terminal.turn", async () => {
  const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
  const herdr = new RecordingHerdrClient();
  herdr.terminals = [
    makeTerminal({ address: "t1", turn: 0, labels: {} }),
    makeTerminal({ address: "t2", argv: ["zsh"], reported: false, status: null, turn: 3, labels: { [HERDR_SEEN_LABEL]: "3" } }),
  ];
  const svc = createBoardService({
    herdrClient: herdr,
    projectResolver: makeRepoResolver(),
    store,
    eventBus: createBoardEventBus({ store, retentionMaxEvents: 100, retentionMaxHours: 24 }),
    logger: createNoopLogger(),
    activityThrottleMs: 100,
    crashedAgentRetentionHours: 24,
    machinePollIntervalMs: 60_000,
  });
  await svc.start();

  // Plain terminal t2 must not create an agent record or accept markAgentRead.
  expect(store.getAgentRecord(AgentIdSchema.parse("m1:t2"))).toBeNull();
  expect(svc.markAgentRead(AgentIdSchema.parse("m1:t2"))).toEqual({ ok: false, code: "AGENT_NOT_FOUND" });
  expect(svc.getTerminalRuntime(TerminalIdSchema.parse("m1:t2"))).not.toBeNull();

  // Marking t1 (turn=0) read without upToTurn or with higher upToTurn writes herdr.seen=0 (not > turn).
  expect(svc.markAgentRead(AgentIdSchema.parse("m1:t1"), 4)).toMatchObject({ ok: true });
  await vi.waitFor(() => {
    expect(herdr.labelCalls).toEqual([{ terminal: "t1", labels: { [HERDR_SEEN_LABEL]: "0" } }]);
  });

  await svc.stop();
  store.close();
});

it("logs failure without blocking markAgentRead and allows retry on next markAgentRead", async () => {
  const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
  const herdr = new RecordingHerdrClient();
  const { logger, warns } = createRecordingLogger();
  herdr.terminals = [makeTerminal({ address: "t1", turn: 5 })];
  herdr.failNextLabelWrite = new Error("unavailable");
  const svc = createBoardService({
    herdrClient: herdr,
    projectResolver: makeRepoResolver(),
    store,
    eventBus: createBoardEventBus({ store, retentionMaxEvents: 100, retentionMaxHours: 24 }),
    logger,
    activityThrottleMs: 100,
    crashedAgentRetentionHours: 24,
    machinePollIntervalMs: 60_000,
  });
  await svc.start();

  expect(svc.markAgentRead(AgentIdSchema.parse("m1:t1"), 5)).toEqual({
    ok: true,
    output: { agentId: "m1:t1", readUpToTurn: 5, status: "idle", changed: true },
  });
  await vi.waitFor(() => {
    expect(warns.some((w) => /label|seen/iu.test(w.event))).toBe(true);
  });

  // Subsequent markRead still attempts to write herdr.seen when label is absent.
  expect(svc.markAgentRead(AgentIdSchema.parse("m1:t1"), 5)).toMatchObject({ ok: true });
  await vi.waitFor(() => {
    expect(herdr.labelCalls).toHaveLength(2);
    expect(herdr.terminals[0]?.labels[HERDR_SEEN_LABEL]).toBe("5");
  });

  await svc.stop();
  store.close();
});

it("a hanging write on one terminal does not hold up another, and a missing terminal is logged", async () => {
  const { logger, warns } = createRecordingLogger();
  const herdr = new RecordingHerdrClient();
  const written: string[] = [];
  const hang = new Promise<HerdrTerminal>(() => undefined);
  herdr.setTerminalLabels = (params) => {
    written.push(params.terminal);
    return params.terminal === "box2/t1" ? hang : Promise.resolve(makeTerminal({}));
  };
  const writer = new SeenLabelWriter(herdr, logger);
  const agentId = AgentIdSchema.parse("m1:t1");
  writer.syncOnMarkRead({ agentId, hcAddress: "box2/t1", terminal: makeTerminal({ address: "box2/t1" }), upToTurn: undefined });
  writer.syncOnMarkRead({ agentId, hcAddress: "t1", terminal: makeTerminal({}), upToTurn: undefined });
  writer.syncOnMarkRead({ agentId, hcAddress: undefined, terminal: undefined, upToTurn: undefined });
  await vi.waitFor(() => {
    expect(written).toEqual(["box2/t1", "t1"]);
  });
  expect(warns.map((w) => w.event)).toEqual(["herdr_seen_label_write_failed"]);
});

async function bootWithHeldWrites(logger: ServerLogger) {
  const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
  const herdr = new RecordingHerdrClient();
  herdr.terminals = [makeTerminal({ address: "t1", turn: 6 })];
  const sent: string[] = [];
  const held: { resolve: () => void; reject: (err: Error) => void }[] = [];
  herdr.setTerminalLabels = (params) => {
    sent.push(params.labels[HERDR_SEEN_LABEL] ?? "");
    return new Promise<HerdrTerminal>((resolve, reject) => {
      held.push({ resolve: () => { resolve(makeTerminal({ labels: params.labels })); }, reject });
    });
  };
  herdr.close = () => {
    for (const write of held) write.reject(new Error("connection closed"));
    return Promise.resolve();
  };
  const svc = createBoardService({
    herdrClient: herdr,
    projectResolver: makeRepoResolver(),
    store,
    eventBus: createBoardEventBus({ store, retentionMaxEvents: 100, retentionMaxHours: 24 }),
    logger,
    activityThrottleMs: 100,
    crashedAgentRetentionHours: 24,
    machinePollIntervalMs: 60_000,
  });
  await svc.start();
  const markRead = (turn: number) => svc.markAgentRead(AgentIdSchema.parse("m1:t1"), turn);
  const stop = async () => {
    await svc.stop();
    store.close();
  };
  return { herdr, sent, held, markRead, stop };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

it("does not send a queued write once a larger herdr.seen arrived from elsewhere", async () => {
  const { herdr, sent, held, markRead, stop } = await bootWithHeldWrites(createNoopLogger());
  markRead(3);
  await flush();
  markRead(4);
  await flush();
  await herdr.handlers?.onEvent({ seq: 2, type: "labels", terminal: "t1", data: { labels: { [HERDR_SEEN_LABEL]: "6" } } });
  held[0]?.resolve();
  await flush();
  expect(sent).toEqual(["3"]);
  await stop();
});

it("does not lower or repeat a written value before the labels event echoes back", async () => {
  const { sent, held, markRead, stop } = await bootWithHeldWrites(createNoopLogger());
  markRead(5);
  await flush();
  held[0]?.resolve();
  await flush();
  markRead(3);
  markRead(5);
  await flush();
  expect(sent).toEqual(["5"]);
  await stop();
});

it("writes again after someone elsewhere lowered the label", async () => {
  const { herdr, sent, held, markRead, stop } = await bootWithHeldWrites(createNoopLogger());
  markRead(5);
  await flush();
  held[0]?.resolve();
  await flush();
  for (const [seq, seen] of [[2, "5"], [3, "4"]] as const) {
    await herdr.handlers?.onEvent({ seq, type: "labels", terminal: "t1", data: { labels: { [HERDR_SEEN_LABEL]: seen } } });
  }
  markRead(5);
  await flush();
  expect(sent).toEqual(["5", "5"]);
  held[1]?.resolve();
  await stop();
});

it("does not log a write rejected by shutdown", async () => {
  const { logger, warns } = createRecordingLogger();
  const { markRead, stop } = await bootWithHeldWrites(logger);
  markRead(5);
  await flush();
  await stop();
  expect(warns).toEqual([]);
});
