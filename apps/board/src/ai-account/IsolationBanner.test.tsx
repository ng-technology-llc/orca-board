// @vitest-environment happy-dom
import {
  ISOLATION_CHECK_NAMES,
  Segment6BoardEventSchema,
  type IsolationCheckName,
  type IsolationStatusOutput,
  type Segment6BoardEvent,
} from "@orca-board/contract";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { createBoardApiClient } from "../shared/api-client.ts";
import { createBrowserCredentialStore, type StorageLike } from "../pairing/auth.ts";
import type { EventStreamAdapter } from "../agents/event-stream.ts";
import type { IsolationClient } from "./isolation-client.ts";
import { BoardApp } from "../BoardApp.tsx";
import { IsolationBanner, formatIsolationCheckLabel } from "./IsolationBanner.tsx";

afterEach(() => {
  cleanup();
});

function createMemoryStorage(initialToken?: string): StorageLike {
  const map = new Map<string, string>();
  if (initialToken !== undefined) map.set("orca-board.owner-token", initialToken);
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: (key) => { map.delete(key); },
  };
}

class ControllableSseStream {
  private readonly queue: Segment6BoardEvent[] = [];
  private waiter: ((result: IteratorResult<Segment6BoardEvent>) => void) | null = null;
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
              const queued = this.queue.shift();
              if (queued !== undefined) return Promise.resolve({ done: false, value: queued });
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

const SNAPSHOT_EVENT: Segment6BoardEvent = Segment6BoardEventSchema.parse({
  kind: "snapshot",
  seq: 1,
  serverTime: "2026-12-07T12:00:00.000Z",
  reason: "initial",
  projects: [],
});

const ISOLATED_STATUS: IsolationStatusOutput = {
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

function makeAllFailedStatus(): IsolationStatusOutput {
  return {
    serverTime: "2026-12-07T12:00:00.000Z",
    state: "unisolated_check_failed",
    aiAccountInstalled: true,
    selfCheckPassed: false,
    bannerRed: true,
    machineCode: "m2",
    machineLabel: "orca-ai",
    checkedAt: "2026-12-07T12:00:00.000Z",
    failedCheckName: "network_isolation",
    checks: ISOLATION_CHECK_NAMES.map((name: IsolationCheckName) => ({
      name,
      status: "fail" as const,
      code: "failed_code",
    })),
  };
}

it("renders localized check names for all 13 isolation checks in zh-CN and en with zero raw identifiers", async () => {
  const user = userEvent.setup();
  const onRecheck = vi.fn();
  const allFailed = makeAllFailedStatus();

  for (const locale of ["zh-CN", "en"] as const) {
    const { unmount } = render(
      <IsolationBanner
        locale={locale}
        isAuthenticated={true}
        status={allFailed}
        isUnconfirmed={false}
        isRechecking={false}
        onRecheck={onRecheck}
      />,
    );
    const banner = screen.getByTestId("isolation-red-banner");
    expect(banner.className).toContain("alert-banner--error");
    const text = banner.textContent;
    for (const checkName of ISOLATION_CHECK_NAMES) {
      expect(text).toContain(formatIsolationCheckLabel(locale, checkName));
      expect(text).not.toContain(checkName);
    }
    expect(text).not.toContain("network_isolation");
    expect(text).not.toContain("failed_code");
    expect(text).not.toContain("/home/");
    await user.click(screen.getByTestId("isolation-recheck-button"));
    unmount();
  }
  expect(onRecheck).toHaveBeenCalledTimes(2);
});

it("fails closed with red unconfirmed banner when status is null or unchecked and hides only when isolated", () => {
  const { rerender, container } = render(
    <IsolationBanner
      locale="zh-CN"
      isAuthenticated={true}
      status={null}
      isUnconfirmed={true}
      isRechecking={false}
      onRecheck={() => { /* noop */ }}
    />,
  );
  const unconfirmed = screen.getByTestId("isolation-red-banner");
  expect(unconfirmed.getAttribute("data-banner-mode")).toBe("unconfirmed");
  expect(unconfirmed.textContent).toContain("隔离状态无法确认");

  rerender(
    <IsolationBanner
      locale="zh-CN"
      isAuthenticated={true}
      status={{
        serverTime: "2026-12-07T12:00:00.000Z",
        state: "unchecked",
        aiAccountInstalled: false,
        selfCheckPassed: false,
        bannerRed: true,
        machineCode: null,
        machineLabel: null,
        checkedAt: null,
        failedCheckName: null,
        checks: [],
      }}
      isUnconfirmed={true}
      isRechecking={false}
      onRecheck={() => { /* noop */ }}
    />,
  );
  expect(screen.getByTestId("isolation-red-banner").getAttribute("data-banner-mode")).toBe("unconfirmed");

  rerender(
    <IsolationBanner
      locale="en"
      isAuthenticated={true}
      status={ISOLATED_STATUS}
      isUnconfirmed={false}
      isRechecking={false}
      onRecheck={() => { /* noop */ }}
    />,
  );
  expect(container.innerHTML).toBe("");
});

function createBoardFixture(isolationClient: IsolationClient, stream: ControllableSseStream) {
  const apiBundle = createBoardApiClient({
    baseUrl: "http://127.0.0.1:47821",
    getToken: () => "tok-owner",
    fetch: () =>
      Promise.resolve(
        new Response(
          JSON.stringify({ serverTime: "2026-12-07T12:00:00.000Z", pending: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
  });
  return (
    <BoardApp
      initialLocale="zh-CN"
      apiBundle={apiBundle}
      isolationClient={isolationClient}
      eventStreamAdapter={stream.toAdapter()}
      credentialStore={createBrowserCredentialStore(createMemoryStorage("tok-owner"))}
      isolationRetryDelayMs={25}
    />
  );
}

it("shows fail-closed red banner on 503 fetch error, auto-retries to recovery, and applies SSE isolation_changed immediately even while HTTP fails", async () => {
  const stream = new ControllableSseStream();
  stream.push(SNAPSHOT_EVENT);
  let calls = 0;
  let allowHttpSuccess = false;
  const isolationClient: IsolationClient = {
    getStatus: () => {
      calls += 1;
      if (!allowHttpSuccess) return Promise.reject(new TypeError("503 backend unavailable"));
      return Promise.resolve(ISOLATED_STATUS);
    },
    runCheck: () => Promise.reject(new TypeError("503 backend unavailable")),
  };
  render(createBoardFixture(isolationClient, stream));

  await waitFor(() => {
    const banner = screen.getByTestId("isolation-red-banner");
    expect(banner.getAttribute("data-banner-mode")).toBe("unconfirmed");
    expect(banner.textContent).toContain("隔离状态无法确认");
  });
  await waitFor(() => { expect(calls).toBeGreaterThanOrEqual(2); });

  stream.push(
    Segment6BoardEventSchema.parse({
      kind: "isolation_changed",
      seq: 1,
      serverTime: "2026-12-07T12:00:05.000Z",
      status: {
        ...ISOLATED_STATUS,
        state: "unisolated_check_failed",
        selfCheckPassed: false,
        bannerRed: true,
        failedCheckName: "network_isolation",
        checks: [{ name: "owner_loopback_port_blocked", status: "fail", code: "loopback_probe_reachable" }],
      },
    }),
  );
  await waitFor(() => {
    const banner = screen.getByTestId("isolation-red-banner");
    expect(banner.getAttribute("data-banner-mode")).toBe("check_failed");
    expect(banner.textContent).toContain("本机回环端口隔离");
    expect(banner.textContent).not.toContain("owner_loopback_port_blocked");
  });

  allowHttpSuccess = true;
  await waitFor(() => {
    expect(screen.queryByTestId("isolation-red-banner")).toBeNull();
  });
  stream.close();
});
