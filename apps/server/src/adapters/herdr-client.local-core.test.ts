import { expect, it } from "vitest";
import type { z } from "zod";
import { createHerdrClient } from "./herdr-client.ts";
import type { HerdrConnection } from "./herdr-connection.ts";
import type { HerdrSnapshotPayload } from "./herdr-types.ts";
import { createNoopLogger } from "./logger.ts";

function makeConn(onCall: (method: string, params: Record<string, unknown>) => unknown): HerdrConnection {
  let closed = false;
  return {
    async call<T>(method: string, params: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
      const raw = await Promise.resolve(onCall(method, params));
      return schema.parse(raw);
    },
    isClosed: () => closed,
    close: () => {
      closed = true;
      return Promise.resolve();
    },
  };
}

it("populates localCore on initial snapshot when hello RPC succeeds", async () => {
  const snapshots: HerdrSnapshotPayload[] = [];
  const client = createHerdrClient({
    bin: "fake-hc",
    reconnectInitialMs: 50,
    reconnectMaxMs: 200,
    heartbeatTimeoutMs: 10_000,
    logger: createNoopLogger(),
    openConnection: () =>
      makeConn((method) => {
        if (method === "events.subscribe") return { seq: 1, terminals: [] };
        if (method === "terminal.list") return { terminals: [], hidden_finished: 0, machines: [] };
        if (method === "hello") return { core: { id: "local-core-id", name: "local-host" } };
        throw new Error(`Unexpected method: ${method}`);
      }),
  });
  await client.start({
    onSnapshot: (s) => {
      snapshots.push(s);
    },
    onEvent: () => undefined,
  });
  await client.close();

  expect(snapshots).toHaveLength(1);
  expect(snapshots[0]?.localCore).toEqual({ id: "local-core-id", name: "local-host" });
});

it("omits localCore cleanly when hello RPC is unavailable", async () => {
  const snapshots: HerdrSnapshotPayload[] = [];
  const client = createHerdrClient({
    bin: "fake-hc",
    reconnectInitialMs: 50,
    reconnectMaxMs: 200,
    heartbeatTimeoutMs: 10_000,
    logger: createNoopLogger(),
    openConnection: () =>
      makeConn((method) => {
        if (method === "events.subscribe") return { seq: 1, terminals: [] };
        if (method === "terminal.list") return { terminals: [], hidden_finished: 0, machines: [] };
        throw new Error(`Method not supported: ${method}`);
      }),
  });
  await client.start({
    onSnapshot: (s) => {
      snapshots.push(s);
    },
    onEvent: () => undefined,
  });
  await client.close();

  expect(snapshots).toHaveLength(1);
  expect(snapshots[0]?.localCore).toBeUndefined();
});
