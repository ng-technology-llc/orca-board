import { afterEach, expect, it, vi } from "vitest";
import type { z } from "zod";
import { createHerdrClient } from "./herdr-client.ts";
import type {
  HerdrConnection,
  HerdrConnectionOptions,
  HerdrNotification,
} from "./herdr-connection.ts";
import type {
  HerdrFactEvent,
  HerdrSnapshotPayload,
  HerdrTerminal,
} from "./herdr-types.ts";
import { createNoopLogger } from "./logger.ts";

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolveFn: ((value: T) => void) | null = null;
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });
  return {
    promise,
    resolve(value: T): void {
      resolveFn?.(value);
    },
  };
}

interface FakeHandle {
  readonly label: string;
  readonly connection: HerdrConnection;
  emit(notification: HerdrNotification): void;
  disconnect(reason: string): void;
}

type CallHandler = (method: string, params: Record<string, unknown>) => unknown;

function createFakeHandle(
  options: HerdrConnectionOptions,
  onCall: CallHandler,
): FakeHandle {
  let closed = false;
  const connection: HerdrConnection = {
    async call<T>(
      method: string,
      params: Record<string, unknown>,
      resultSchema: z.ZodType<T>,
    ): Promise<T> {
      const raw = await onCall(method, params);
      return resultSchema.parse(raw);
    },
    isClosed(): boolean {
      return closed;
    },
    close(): Promise<void> {
      closed = true;
      return Promise.resolve();
    },
  };
  return {
    label: options.label,
    connection,
    emit(notification: HerdrNotification): void {
      options.onNotification?.(notification);
    },
    disconnect(reason: string): void {
      closed = true;
      options.onClose?.(reason);
    },
  };
}

function makeTerminal(
  address: string,
  state: "idle" | "working" | "done",
  turn: number,
): HerdrTerminal {
  return {
    address,
    name: address,
    parent: null,
    labels: {},
    argv: ["claude"],
    cwd: "/repo",
    state: "live",
    created_ms: 1000,
    title: "",
    turn,
    reported: true,
    status: { state, app: "claude-code", msg: "" },
    status_ms: 1000,
    foreground: null,
  };
}

const REMOTE_MACHINE = {
  name: "remote1",
  target: "ssh",
  id: "m-id-1",
  host: "h1",
  session: "s1",
  version: "0.1.23",
  state: "connected",
};

function titleEvent(seq: number, title: string): HerdrNotification {
  return { method: "event", params: { seq, type: "title", terminal: "t1", data: { title } } };
}

afterEach(() => {
  vi.useRealTimers();
});

it("uses atomic events.subscribe terminals for initial snapshot while keeping terminal.list machines and duration", async () => {
  const listStarted = createDeferred<undefined>();
  const listGate = createDeferred<unknown>();
  const handles: FakeHandle[] = [];
  const t1Idle = makeTerminal("t1", "idle", 1);
  const t1Working = makeTerminal("t1", "working", 1);
  const t1Done = makeTerminal("t1", "done", 2);
  const t2CreatedLater = makeTerminal("t2", "working", 1);

  const client = createHerdrClient({
    bin: "fake-hc",
    reconnectInitialMs: 50,
    reconnectMaxMs: 200,
    heartbeatTimeoutMs: 10_000,
    logger: createNoopLogger(),
    openConnection(opts) {
      const handle = createFakeHandle(opts, (method) => {
        if (method === "events.subscribe") return { seq: 1, terminals: [t1Idle] };
        if (method === "terminal.list") {
          listStarted.resolve(undefined);
          return listGate.promise;
        }
        if (method === "machine.list") return { machines: [REMOTE_MACHINE] };
        throw new Error(`Unexpected method: ${method}`);
      });
      handles.push(handle);
      return handle.connection;
    },
  });

  const snapshots: HerdrSnapshotPayload[] = [];
  const events: HerdrFactEvent[] = [];
  const startPromise = client.start({
    onSnapshot(snapshot) {
      snapshots.push(snapshot);
    },
    onEvent(event) {
      events.push(event);
    },
  });

  await listStarted.promise;
  const eventsHandle = handles.find((h) => h.label === "events");
  eventsHandle?.emit({
    method: "event",
    params: { seq: 2, type: "status", terminal: "t1", data: { status: { state: "working", app: "claude-code", msg: "" } } },
  });
  eventsHandle?.emit({ method: "missed", params: { seq: 3, terminals: [t1Working] } });

  listGate.resolve({ terminals: [t1Done, t2CreatedLater], hidden_finished: 0, machines: [REMOTE_MACHINE] });
  await startPromise;
  await client.close();

  expect(snapshots.map((s) => `${s.source}:${String(s.seq)}`)).toEqual(["initial:1", "missed:3"]);
  expect(snapshots[0]?.terminals.map((t) => `${t.address}:${t.status?.state ?? "none"}`)).toEqual(["t1:idle"]);
  expect(snapshots[0]?.machines).toHaveLength(1);
  expect(snapshots[0]?.listDurationMs).toBeTypeOf("number");
  expect(events.map((e) => e.seq)).toEqual([2]);
});

it("drops events and missed snapshots with seq <= last dispatched seq across initial-sync boundary and steady state", async () => {
  const listStarted = createDeferred<undefined>();
  const listGate = createDeferred<unknown>();
  const finalEventSeen = createDeferred<undefined>();
  const handles: FakeHandle[] = [];
  let boundaryEventsSent = false;

  const client = createHerdrClient({
    bin: "fake-hc",
    reconnectInitialMs: 50,
    reconnectMaxMs: 200,
    heartbeatTimeoutMs: 10_000,
    logger: createNoopLogger(),
    openConnection(opts) {
      const handle = createFakeHandle(opts, (method) => {
        if (method === "events.subscribe") return { seq: 5, terminals: [] };
        if (method === "terminal.list") {
          listStarted.resolve(undefined);
          return listGate.promise;
        }
        if (method === "machine.list") return { machines: [] };
        throw new Error(`Unexpected method: ${method}`);
      });
      handles.push(handle);
      return handle.connection;
    },
  });

  const timeline: string[] = [];
  const startPromise = client.start({
    onSnapshot(snapshot) {
      timeline.push(`snapshot:${snapshot.source}:${String(snapshot.seq)}`);
      if (snapshot.source === "initial" && !boundaryEventsSent) {
        boundaryEventsSent = true;
        const eventsHandle = handles.find((h) => h.label === "events");
        eventsHandle?.emit(titleEvent(15, "stale-boundary"));
        eventsHandle?.emit(titleEvent(20, "equal-boundary"));
      }
    },
    onEvent(event) {
      timeline.push(`event:${event.type}:${String(event.seq)}`);
      if (event.seq === 51) finalEventSeen.resolve(undefined);
    },
  });

  await listStarted.promise;
  const eventsHandle = handles.find((h) => h.label === "events");
  eventsHandle?.emit({ method: "missed", params: { seq: 20, terminals: [] } });
  listGate.resolve({ terminals: [], hidden_finished: 0, machines: [] });
  await startPromise;

  eventsHandle?.emit({ method: "missed", params: { seq: 50, terminals: [] } });
  eventsHandle?.emit(titleEvent(49, "stale-steady"));
  eventsHandle?.emit(titleEvent(50, "equal-steady"));
  eventsHandle?.emit({ method: "missed", params: { seq: 50, terminals: [] } });
  eventsHandle?.emit(titleEvent(51, "fresh-steady"));

  await finalEventSeen.promise;
  await client.close();

  expect(timeline).toEqual(["snapshot:initial:5", "snapshot:missed:20", "snapshot:missed:50", "event:title:51"]);
});

it("resets seq watermark on reconnect so lower seqs from a restarted daemon are still delivered", async () => {
  vi.useFakeTimers();
  const reconnectedEventSeen = createDeferred<undefined>();
  const handles: FakeHandle[] = [];
  let subCalls = 0;

  const client = createHerdrClient({
    bin: "fake-hc",
    reconnectInitialMs: 50,
    reconnectMaxMs: 200,
    heartbeatTimeoutMs: 10_000,
    logger: createNoopLogger(),
    openConnection(opts) {
      const handle = createFakeHandle(opts, (method) => {
        if (method === "events.subscribe") {
          subCalls += 1;
          return { seq: subCalls === 1 ? 50 : 1, terminals: [] };
        }
        if (method === "terminal.list") return { terminals: [], hidden_finished: 0, machines: [] };
        throw new Error(`Unexpected method: ${method}`);
      });
      handles.push(handle);
      return handle.connection;
    },
  });

  const timeline: string[] = [];
  await client.start({
    onSnapshot(snapshot) {
      timeline.push(`snapshot:${snapshot.source}:${String(snapshot.seq)}`);
    },
    onEvent(event) {
      timeline.push(`event:${event.type}:${String(event.seq)}`);
      if (event.seq === 2) reconnectedEventSeen.resolve(undefined);
    },
  });

  const firstEvents = handles.find((h) => h.label === "events");
  firstEvents?.disconnect("daemon_restarted");
  await vi.advanceTimersByTimeAsync(50);

  const secondEvents = handles.filter((h) => h.label === "events")[1];
  expect(secondEvents).toBeDefined();
  secondEvents?.emit({ method: "event", params: { seq: 1, type: "title", terminal: "t1", data: { title: "dup" } } });
  secondEvents?.emit({ method: "event", params: { seq: 2, type: "title", terminal: "t1", data: { title: "fresh" } } });
  await reconnectedEventSeen.promise;
  await client.close();

  expect(timeline).toEqual([
    "snapshot:initial:50",
    "snapshot:reconnect:1",
    "event:title:2",
  ]);
});
