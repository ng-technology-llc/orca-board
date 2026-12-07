import {
  AgentIdSchema,
  ConversationEventSchema,
  GetConversationOutputSchema,
  type ConversationEvent,
  type SubscribeConversationInput,
} from "@orca-board/contract";
import { ORPCError } from "@orpc/client";
import { expect, it } from "vitest";
import { createConversationStore } from "./conversation-store.ts";
import {
  startConversationEventStream,
  type ConversationStreamAdapter,
} from "./conversation-stream.ts";

function toIterable(
  events: readonly ConversationEvent[],
  onEnd?: () => void,
): AsyncIterable<ConversationEvent> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<ConversationEvent> {
      let i = 0;
      return {
        next(): Promise<IteratorResult<ConversationEvent>> {
          const item = events[i];
          if (item !== undefined) {
            i += 1;
            return Promise.resolve({ done: false, value: item });
          }
          onEnd?.();
          return Promise.resolve({ done: true, value: undefined });
        },
      };
    },
  };
}

function makeResetAndAppendEvents(): {
  readonly reset: ConversationEvent;
  readonly appended: ConversationEvent;
} {
  return {
    reset: ConversationEventSchema.parse({
      kind: "conversation_reset", seq: 4, serverTime: "2026-12-07T10:00:05.000Z",
      agentId: "m1:t1", reason: "file_rotated", sessionId: "sess-1",
    }),
    appended: ConversationEventSchema.parse({
      kind: "conversation_blocks_appended", seq: 5, serverTime: "2026-12-07T10:00:06.000Z",
      agentId: "m1:t1", sessionId: "sess-1",
      blocks: [{
        id: "b1", sessionId: "sess-1", timestamp: "2026-12-07T10:00:06.000Z",
        kind: "assistant_reply", text: "after reload", isError: false, truncated: false, outputId: null,
      }],
    }),
  };
}

it("streams conversation updates, passes afterSeq/lastEventId, and reloads on conversation_reset", async () => {
  const store = createConversationStore();
  store.applyInitialPage(
    GetConversationOutputSchema.parse({
      agentId: "m1:t1", serverTime: "2026-12-07T10:00:00.000Z", conversationSeq: 2,
      hasPreviousSessions: false, mode: "empty", sessionId: null, isCurrentSession: true,
      blocks: [], olderCursor: null, hasMoreOlder: false,
    }),
  );

  const calls: { readonly input: SubscribeConversationInput; readonly lastEventId: string | undefined }[] = [];
  const { reset, appended } = makeResetAndAppendEvents();
  let reloadCalls = 0;
  let stopFn: (() => void) | null = null;

  const adapter: ConversationStreamAdapter = {
    subscribeConversation(input, options) {
      calls.push({ input, lastEventId: options.lastEventId });
      if (calls.length === 1) return Promise.resolve(toIterable([reset]));
      return Promise.resolve(toIterable([appended], () => { stopFn?.(); }));
    },
  };

  const handle = startConversationEventStream({
    agentId: AgentIdSchema.parse("m1:t1"),
    adapter,
    store,
    onReloadRequired: () => { reloadCalls += 1; return Promise.resolve(); },
    onUnauthorized: () => { throw new Error("unexpected unauthorized"); },
    onVersionMismatch: () => { throw new Error("unexpected version mismatch"); },
    waitForReconnect: () => Promise.resolve(),
  });
  stopFn = handle.stop;
  await handle.done;

  expect(reloadCalls).toBe(1);
  expect(calls).toEqual([
    { input: { agentId: "m1:t1", afterSeq: 2 }, lastEventId: "2" },
    { input: { agentId: "m1:t1", afterSeq: 4 }, lastEventId: "4" },
  ]);
  expect(store.getSnapshot().blocks).toHaveLength(1);
});

it("stops immediately on 401 UNAUTHORIZED", async () => {
  const store = createConversationStore();
  let unauthorizedCount = 0;
  const handle = startConversationEventStream({
    agentId: AgentIdSchema.parse("m1:t1"),
    adapter: {
      subscribeConversation: () =>
        Promise.reject(new ORPCError("UNAUTHORIZED", { status: 401, message: "UNAUTHORIZED" })),
    },
    store,
    onReloadRequired: () => Promise.resolve(),
    onUnauthorized: () => { unauthorizedCount += 1; },
    onVersionMismatch: () => { throw new Error("unexpected version mismatch"); },
    waitForReconnect: () => Promise.resolve(),
  });
  await handle.done;
  expect(unauthorizedCount).toBe(1);
});
