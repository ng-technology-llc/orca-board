import { TerminalIdSchema, type TerminalScreenStreamEvent } from "@orca-board/contract";
import { ORPCError } from "@orpc/client";
import { expect, it, vi } from "vitest";
import {
  startTerminalScreenStream,
  type TerminalScreenStreamAdapter,
} from "./terminal-screen-stream.ts";

function makeEventsIterable(
  events: readonly TerminalScreenStreamEvent[],
): AsyncIterable<TerminalScreenStreamEvent> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<TerminalScreenStreamEvent> {
      let index = 0;
      return {
        next(): Promise<IteratorResult<TerminalScreenStreamEvent>> {
          const item = events[index];
          if (item === undefined) return Promise.resolve({ done: true, value: undefined });
          index += 1;
          return Promise.resolve({ done: false, value: item });
        },
      };
    },
  };
}

it("reconnects on end(reason=disconnected) and stops with onEnded on real terminal exit", async () => {
  const calls: string[] = [];
  let attempt = 0;
  const adapter: TerminalScreenStreamAdapter = {
    watchScreen: () => {
      attempt += 1;
      if (attempt === 1) {
        return Promise.resolve(
          makeEventsIterable([
            { kind: "init", cols: 80, rows: 24 },
            { kind: "output", data: "YQ==" },
            { kind: "end", reason: "disconnected" },
          ]),
        );
      }
      return Promise.resolve(
        makeEventsIterable([
          { kind: "init", cols: 100, rows: 30 },
          { kind: "resize", cols: 120, rows: 40 },
          { kind: "output", data: "Yg==" },
          { kind: "end", reason: "exited" },
        ]),
      );
    },
  };
  const handle = startTerminalScreenStream({
    terminalId: TerminalIdSchema.parse("m1:t1"),
    adapter,
    onInit: (cols, rows, reconnect) => { calls.push(`init:${String(cols)}x${String(rows)}:${String(reconnect)}`); },
    onOutput: (data) => { calls.push(`out:${data}`); },
    onResize: (cols, rows) => { calls.push(`resize:${String(cols)}x${String(rows)}`); },
    onEnded: (reason) => { calls.push(`end:${reason}`); },
    onReconnecting: () => { calls.push("reconnecting"); },
    onUnauthorized: () => { calls.push("unauthorized"); },
    onVersionMismatch: () => { calls.push("version"); },
    waitForReconnect: () => Promise.resolve(),
  });
  await handle.done;
  expect(calls).toEqual([
    "init:80x24:false",
    "out:YQ==",
    "reconnecting",
    "init:100x30:true",
    "resize:120x40",
    "out:Yg==",
    "end:exited",
  ]);
});

it("stops on UNAUTHORIZED and CONTRACT_VERSION_MISMATCH without retrying", async () => {
  const onUnauthorized = vi.fn();
  const onVersionMismatch = vi.fn();
  const unauthHandle = startTerminalScreenStream({
    terminalId: TerminalIdSchema.parse("m1:t1"),
    adapter: { watchScreen: () => Promise.reject(new ORPCError("UNAUTHORIZED", { status: 401 })) },
    onInit: vi.fn(), onOutput: vi.fn(), onResize: vi.fn(),
    onEnded: vi.fn(), onReconnecting: vi.fn(),
    onUnauthorized, onVersionMismatch,
    waitForReconnect: () => Promise.resolve(),
  });
  await unauthHandle.done;
  expect(onUnauthorized).toHaveBeenCalledTimes(1);

  const mismatchHandle = startTerminalScreenStream({
    terminalId: TerminalIdSchema.parse("m1:t1"),
    adapter: { watchScreen: () => Promise.reject(new ORPCError("CONTRACT_VERSION_MISMATCH", { status: 426 })) },
    onInit: vi.fn(), onOutput: vi.fn(), onResize: vi.fn(),
    onEnded: vi.fn(), onReconnecting: vi.fn(),
    onUnauthorized, onVersionMismatch,
    waitForReconnect: () => Promise.resolve(),
  });
  await mismatchHandle.done;
  expect(onVersionMismatch).toHaveBeenCalledTimes(1);
});

it("treats TERMINAL_NOT_FOUND as ended and retries transient network errors", async () => {
  let attempt = 0;
  const ended = vi.fn();
  const reconnecting = vi.fn();
  const handle = startTerminalScreenStream({
    terminalId: TerminalIdSchema.parse("m1:t1"),
    adapter: {
      watchScreen: () => {
        attempt += 1;
        if (attempt === 1) return Promise.reject(new TypeError("Failed to fetch"));
        return Promise.reject(new ORPCError("TERMINAL_NOT_FOUND", { status: 404 }));
      },
    },
    onInit: vi.fn(), onOutput: vi.fn(), onResize: vi.fn(),
    onEnded: ended, onReconnecting: reconnecting,
    onUnauthorized: vi.fn(), onVersionMismatch: vi.fn(),
    waitForReconnect: () => Promise.resolve(),
  });
  await handle.done;
  expect(reconnecting).toHaveBeenCalledTimes(1);
  expect(ended).toHaveBeenCalledWith("not_found");
});
