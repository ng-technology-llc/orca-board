// @vitest-environment happy-dom
import {
  ISOLATION_CHECK_NAMES,
  Segment6BoardEventSchema,
  type IsolationCheckName,
  type IsolationStatusOutput,
  type Segment6BoardEvent,
} from "@orca-board/contract";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { createBoardApiClient } from "../shared/api-client.ts";
import { createBrowserCredentialStore, type StorageLike } from "../pairing/auth.ts";
import { BoardApp } from "../BoardApp.tsx";
import type { EventStreamAdapter } from "../agents/event-stream.ts";
import type { IsolationClient } from "./isolation-client.ts";

afterEach(() => {
  cleanup();
});

function createTokenStorage(token: string): StorageLike {
  const map = new Map<string, string>([["orca-board.owner-token", token]]);
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

class MockSseBus {
  private readonly queue: Segment6BoardEvent[] = [];
  private waiter: ((r: IteratorResult<Segment6BoardEvent>) => void) | null = null;
  private closed = false;

  push(event: Segment6BoardEvent): void {
    if (this.closed) return;
    if (this.waiter !== null) {
      const resolve = this.waiter;
      this.waiter = null;
      resolve({ done: false, value: event });
    } else {
      this.queue.push(event);
    }
  }

  close(): void {
    this.closed = true;
    if (this.waiter !== null) {
      const resolve = this.waiter;
      this.waiter = null;
      resolve({ done: true, value: undefined });
    }
  }

  toAdapter(): EventStreamAdapter {
    return {
      subscribeEvents: (...args) => {
        args[1].signal.addEventListener("abort", () => { this.close(); });
        const iterable: AsyncIterable<Segment6BoardEvent> = {
          [Symbol.asyncIterator]: () => ({
            next: () => {
              const item = this.queue.shift();
              if (item !== undefined) return Promise.resolve({ done: false, value: item });
              if (this.closed) return Promise.resolve({ done: true, value: undefined });
              return new Promise((resolve) => { this.waiter = resolve; });
            },
          }),
        };
        return Promise.resolve(iterable);
      },
    };
  }
}

const ISOLATED: IsolationStatusOutput = {
  serverTime: "2026-12-07T12:00:00.000Z",
  state: "isolated",
  aiAccountInstalled: true,
  selfCheckPassed: true,
  bannerRed: false,
  machineCode: "m2",
  machineLabel: "orca-ai",
  checkedAt: "2026-12-07T12:00:00.000Z",
  failedCheckName: null,
  checks: [{ name: "owner_loopback_port_blocked", status: "pass", code: "blocked" }],
};

const FAILED: IsolationStatusOutput = {
  ...ISOLATED,
  state: "unisolated_check_failed",
  selfCheckPassed: false,
  bannerRed: true,
  failedCheckName: "network_isolation",
  checks: ISOLATION_CHECK_NAMES.map((name: IsolationCheckName) => ({
    name,
    status: "fail" as const,
    code: "failed",
  })),
};

function renderBoard(isolationClient: IsolationClient, bus: MockSseBus): void {
  const apiBundle = createBoardApiClient({
    baseUrl: "http://127.0.0.1:47821",
    getToken: () => "tok-owner",
    fetch: () =>
      Promise.resolve(
        new Response(JSON.stringify({ serverTime: "2026-12-07T12:00:00.000Z", pending: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
  });
  render(
    <BoardApp
      initialLocale="zh-CN"
      apiBundle={apiBundle}
      isolationClient={isolationClient}
      eventStreamAdapter={bus.toAdapter()}
      credentialStore={createBrowserCredentialStore(createTokenStorage("tok-owner"))}
      isolationRetryDelayMs={25}
    />,
  );
}

it("keeps red banner when a slow isolated HTTP response arrives after a newer SSE failure", async () => {
  const bus = new MockSseBus();
  bus.push(
    Segment6BoardEventSchema.parse({
      kind: "snapshot", seq: 1, serverTime: "2026-12-07T12:00:00.000Z", reason: "initial", projects: [],
    }),
  );
  const slow: { resolve: ((s: IsolationStatusOutput) => void) | null } = { resolve: null };
  const client: IsolationClient = {
    getStatus: () => new Promise<IsolationStatusOutput>((resolve) => { slow.resolve = resolve; }),
    runCheck: () => Promise.reject(new TypeError("503")),
  };
  renderBoard(client, bus);
  await waitFor(() => { expect(slow.resolve).not.toBeNull(); });
  bus.push(
    Segment6BoardEventSchema.parse({
      kind: "isolation_changed", seq: 1, serverTime: "2026-12-07T12:00:02.000Z", status: FAILED,
    }),
  );
  await waitFor(() => {
    expect(screen.getByTestId("isolation-red-banner").getAttribute("data-banner-mode")).toBe("check_failed");
  });
  await act(async () => {
    slow.resolve?.(ISOLATED);
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(screen.getByTestId("isolation-red-banner").getAttribute("data-banner-mode")).toBe("check_failed");
  bus.close();
});

it("turns red unconfirmed on 503 after isolated on reconnect resync or manual recheck", async () => {
  const user = userEvent.setup();
  const bus = new MockSseBus();
  bus.push(
    Segment6BoardEventSchema.parse({
      kind: "snapshot", seq: 1, serverTime: "2026-12-07T12:00:00.000Z", reason: "initial", projects: [],
    }),
  );
  let failHttp = false;
  const client: IsolationClient = {
    getStatus: () => (failHttp ? Promise.reject(new TypeError("503")) : Promise.resolve(ISOLATED)),
    runCheck: () => Promise.reject(new TypeError("503")),
  };
  renderBoard(client, bus);
  await waitFor(() => { expect(screen.queryByTestId("isolation-red-banner")).toBeNull(); });

  failHttp = true;
  bus.push(
    Segment6BoardEventSchema.parse({
      kind: "snapshot", seq: 2, serverTime: "2026-12-07T12:00:05.000Z", reason: "resync", projects: [],
    }),
  );
  await waitFor(() => {
    expect(screen.getByTestId("isolation-red-banner").getAttribute("data-banner-mode")).toBe("unconfirmed");
  });
  await user.click(screen.getByTestId("isolation-recheck-button"));
  await waitFor(() => {
    expect(screen.getByTestId("isolation-red-banner").getAttribute("data-banner-mode")).toBe("unconfirmed");
  });
  failHttp = false;
  await waitFor(() => { expect(screen.queryByTestId("isolation-red-banner")).toBeNull(); });
  bus.close();
});
