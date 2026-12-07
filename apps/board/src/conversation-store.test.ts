import {
  ConversationEventSchema,
  GetConversationOutputSchema,
  OutboundMessageIdSchema,
  type ConversationBlock,
} from "@orca-board/contract";
import { expect, it } from "vitest";
import { createConversationStore } from "./conversation-store.ts";

function makeAssistantBlock(id: string, text: string): ConversationBlock {
  return {
    id,
    sessionId: "sess-1",
    timestamp: "2026-12-07T10:00:00.000Z",
    kind: "assistant_reply",
    text,
    isError: false,
    truncated: false,
    outputId: null,
  };
}

function makeToolBlock(status: "running" | "succeeded", outputPreview: string | null) {
  return {
    id: "t1",
    sessionId: "sess-1",
    timestamp: "2026-12-07T10:01:02.000Z",
    kind: "tool_call" as const,
    toolCallId: "call_1",
    toolName: "Edit",
    status,
    summary: "Edit file",
    inputPreview: null,
    inputTruncated: false,
    inputOutputId: null,
    fileDiff: null,
    outputPreview,
    outputTruncated: false,
    outputTotalBytes: outputPreview !== null ? outputPreview.length : null,
    outputId: null,
  };
}

function makeConversationPage(blocks: ConversationBlock[], olderCursor: string | null) {
  return GetConversationOutputSchema.parse({
    agentId: "m1:t1",
    serverTime: "2026-12-07T10:01:00.000Z",
    conversationSeq: 2,
    hasPreviousSessions: false,
    mode: "conversation",
    sessionId: "sess-1",
    isCurrentSession: true,
    blocks,
    olderCursor,
    hasMoreOlder: olderCursor !== null,
  });
}

it("loads initial page, prepends older blocks without duplicates, and updates blocks live", () => {
  const store = createConversationStore();
  store.applyInitialPage(
    makeConversationPage(
      [makeAssistantBlock("b2", "second")],
      "cur1.page1payload.0123456789abcdef",
    ),
  );
  expect(store.getSnapshot().blocks.map((b) => b.id)).toEqual(["b2"]);

  store.prependOlderPage(
    makeConversationPage([makeAssistantBlock("b1", "first"), makeAssistantBlock("b2", "dup")], null),
  );
  expect(store.getSnapshot().blocks.map((b) => b.id)).toEqual(["b1", "b2"]);
  expect(store.getSnapshot().hasMoreOlder).toBe(false);

  expect(
    store.applyEvent(
      ConversationEventSchema.parse({
        kind: "conversation_blocks_appended",
        seq: 3,
        serverTime: "2026-12-07T10:01:02.000Z",
        agentId: "m1:t1",
        sessionId: "sess-1",
        blocks: [makeToolBlock("running", null)],
      }),
    ),
  ).toBe("applied");

  expect(
    store.applyEvent(
      ConversationEventSchema.parse({
        kind: "conversation_block_updated",
        seq: 4,
        serverTime: "2026-12-07T10:01:03.000Z",
        agentId: "m1:t1",
        sessionId: "sess-1",
        block: makeToolBlock("succeeded", "ok"),
      }),
    ),
  ).toBe("applied");
  expect(store.getSnapshot().blocks[2]).toEqual(
    expect.objectContaining({ kind: "tool_call", status: "succeeded", outputPreview: "ok" }),
  );
});

it("tracks outbound messages through queued/delivered to read and deduplicates matched blocks", () => {
  const store = createConversationStore();
  store.applyInitialPage(
    GetConversationOutputSchema.parse({
      agentId: "m1:t1", serverTime: "2026-12-07T10:01:00.000Z", conversationSeq: 1,
      hasPreviousSessions: false, mode: "empty", sessionId: null, isCurrentSession: true,
      blocks: [], olderCursor: null, hasMoreOlder: false,
    }),
  );

  const msgId = OutboundMessageIdSchema.parse("msg:abc123456789");
  store.recordOutboundMessage({
    messageId: msgId, text: "Check tests", imageCount: 1,
    sentAt: "2026-12-07T10:01:01.000Z", deliveryState: "queued",
  });
  expect(store.getSnapshot().trackedMessages[0]?.deliveryState).toBe("queued");

  store.applyEvent(ConversationEventSchema.parse({
    kind: "conversation_delivery_updated", seq: 2, serverTime: "2026-12-07T10:01:02.000Z",
    agentId: "m1:t1", messageId: msgId, deliveryState: "delivered", matchedBlockId: null,
  }));
  expect(store.getSnapshot().trackedMessages[0]?.deliveryState).toBe("delivered");

  store.applyEvent(ConversationEventSchema.parse({
    kind: "conversation_blocks_appended", seq: 3, serverTime: "2026-12-07T10:01:03.000Z",
    agentId: "m1:t1", sessionId: "sess-1",
    blocks: [{
      id: "u1", sessionId: "sess-1", timestamp: "2026-12-07T10:01:03.000Z",
      kind: "owner_message", text: "Check tests", imageCount: 1, truncated: false, outputId: null,
    }],
  }));
  store.applyEvent(ConversationEventSchema.parse({
    kind: "conversation_delivery_updated", seq: 4, serverTime: "2026-12-07T10:01:04.000Z",
    agentId: "m1:t1", messageId: msgId, deliveryState: "read", matchedBlockId: "u1",
  }));

  expect(store.getSnapshot().trackedMessages).toHaveLength(0);
  expect(store.getSnapshot().deliveryByBlockId["u1"]).toBe("read");
});

it("handles session switches and triggers reload on conversation_reset", () => {
  const store = createConversationStore();
  store.applyInitialPage(makeConversationPage([makeAssistantBlock("b1", "hi")], null));

  expect(
    store.applyEvent(ConversationEventSchema.parse({
      kind: "conversation_session_switched", seq: 3, serverTime: "2026-12-07T10:02:00.000Z",
      agentId: "m1:t1", previousSessionId: "sess-1", sessionId: "sess-2",
      divider: {
        id: "div-2", sessionId: "sess-2", timestamp: "2026-12-07T10:02:00.000Z",
        kind: "divider", reason: "session_switched", summary: null, previousSessionId: "sess-1",
      },
    })),
  ).toBe("applied");
  expect(store.getSnapshot().sessionId).toBe("sess-2");
  expect(store.getSnapshot().hasPreviousSessions).toBe(true);

  expect(
    store.applyEvent(ConversationEventSchema.parse({
      kind: "conversation_reset", seq: 5, serverTime: "2026-12-07T10:03:00.000Z",
      agentId: "m1:t1", reason: "file_rotated", sessionId: "sess-2",
    })),
  ).toBe("reload_required");
});
