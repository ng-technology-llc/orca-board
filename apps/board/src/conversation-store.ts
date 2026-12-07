import {
  shouldApplyConversationEvent,
  type ConversationEvent,
  type GetConversationOutput,
} from "@orca-board/contract";
import type { BoardApiErrorCode } from "./api-client.ts";
import {
  applyDeliveryUpdatedEvent,
  mergeAppendedBlocks,
  mergePrependedBlocks,
  reconcileTrackedWithBlocks,
  type ConversationStoreSnapshot,
  type ConversationViewMode,
  type TrackedOutboundMessage,
} from "./conversation-store-helpers.ts";
import { ObservableState } from "./observable-store.ts";

export type {
  ConversationStoreSnapshot,
  ConversationViewMode,
  TrackedOutboundMessage,
};

export type ConversationEventApplyStatus =
  | "applied"
  | "ignored"
  | "reload_required";

export interface ConversationStore {
  getSnapshot(): ConversationStoreSnapshot;
  subscribe(listener: () => void): () => void;
  applyInitialPage(page: GetConversationOutput): void;
  prependOlderPage(page: GetConversationOutput): void;
  applyEvent(event: ConversationEvent): ConversationEventApplyStatus;
  recordOutboundMessage(msg: Omit<TrackedOutboundMessage, "matchedBlockId">): void;
  setLoadingOlder(loading: boolean): void;
  setError(code: BoardApiErrorCode | null): void;
  reset(): void;
}

const INITIAL_SNAPSHOT: ConversationStoreSnapshot = {
  mode: "loading",
  sessionId: null,
  isCurrentSession: true,
  hasPreviousSessions: false,
  conversationSeq: null,
  blocks: [],
  olderCursor: null,
  hasMoreOlder: false,
  fallbackReason: null,
  fallbackTerminalId: null,
  trackedMessages: [],
  deliveryByBlockId: {},
  loadingOlder: false,
  errorCode: null,
  liveAppendVersion: 0,
};

type LiveConversationEvent = Exclude<
  ConversationEvent,
  { readonly kind: "conversation_reset" }
>;

class ConversationStoreImpl
  extends ObservableState<ConversationStoreSnapshot>
  implements ConversationStore
{
  constructor() {
    super(INITIAL_SNAPSHOT);
  }

  applyInitialPage(page: GetConversationOutput): void {
    const keepTracked = page.isCurrentSession ? this.snapshot.trackedMessages : [];
    const baseDelivery = page.isCurrentSession ? this.snapshot.deliveryByBlockId : {};
    if (page.mode === "empty") {
      this.setSnapshot({
        ...INITIAL_SNAPSHOT,
        mode: "empty",
        isCurrentSession: true,
        hasPreviousSessions: page.hasPreviousSessions,
        conversationSeq: page.conversationSeq,
        trackedMessages: keepTracked,
        deliveryByBlockId: baseDelivery,
      });
      return;
    }
    if (page.mode === "terminal_fallback") {
      this.setSnapshot({
        ...INITIAL_SNAPSHOT,
        mode: "terminal_fallback",
        sessionId: page.sessionId,
        isCurrentSession: page.isCurrentSession,
        hasPreviousSessions: page.hasPreviousSessions,
        conversationSeq: page.conversationSeq,
        fallbackReason: page.fallbackReason,
        fallbackTerminalId: page.terminalId,
        trackedMessages: keepTracked,
        deliveryByBlockId: baseDelivery,
      });
      return;
    }
    const reconciled = reconcileTrackedWithBlocks(keepTracked, page.blocks, baseDelivery);
    this.setSnapshot({
      ...INITIAL_SNAPSHOT,
      mode: "conversation",
      sessionId: page.sessionId,
      isCurrentSession: page.isCurrentSession,
      hasPreviousSessions: page.hasPreviousSessions,
      conversationSeq: page.conversationSeq,
      blocks: page.blocks,
      olderCursor: page.olderCursor,
      hasMoreOlder: page.hasMoreOlder,
      trackedMessages: reconciled.tracked,
      deliveryByBlockId: reconciled.deliveryByBlockId,
    });
  }

  prependOlderPage(page: GetConversationOutput): void {
    if (page.mode !== "conversation") {
      this.setSnapshot({ ...this.snapshot, loadingOlder: false });
      return;
    }
    this.setSnapshot({
      ...this.snapshot,
      blocks: mergePrependedBlocks(page.blocks, this.snapshot.blocks),
      olderCursor: page.olderCursor,
      hasMoreOlder: page.hasMoreOlder,
      loadingOlder: false,
      errorCode: null,
    });
  }

  private computeLiveUpdate(
    event: LiveConversationEvent,
    nextSeq: number | null,
  ): ConversationStoreSnapshot {
    switch (event.kind) {
      case "conversation_blocks_appended": {
        const nextBlocks = mergeAppendedBlocks(this.snapshot.blocks, event.blocks);
        const rec = reconcileTrackedWithBlocks(
          this.snapshot.trackedMessages,
          nextBlocks,
          this.snapshot.deliveryByBlockId,
        );
        return {
          ...this.snapshot,
          mode: "conversation",
          sessionId: event.sessionId,
          conversationSeq: nextSeq,
          blocks: nextBlocks,
          trackedMessages: rec.tracked,
          deliveryByBlockId: rec.deliveryByBlockId,
          liveAppendVersion: this.snapshot.liveAppendVersion + 1,
          errorCode: null,
        };
      }
      case "conversation_block_updated":
        return {
          ...this.snapshot,
          mode: "conversation",
          sessionId: event.sessionId,
          conversationSeq: nextSeq,
          blocks: mergeAppendedBlocks(this.snapshot.blocks, [event.block]),
          errorCode: null,
        };
      case "conversation_delivery_updated":
        return applyDeliveryUpdatedEvent(this.snapshot, event, nextSeq);
      case "conversation_session_switched":
        return {
          ...this.snapshot,
          mode: "conversation",
          sessionId: event.sessionId,
          isCurrentSession: true,
          hasPreviousSessions: true,
          conversationSeq: nextSeq,
          blocks: mergeAppendedBlocks(this.snapshot.blocks, [event.divider]),
          liveAppendVersion: this.snapshot.liveAppendVersion + 1,
          errorCode: null,
        };
    }
  }

  applyEvent(event: ConversationEvent): ConversationEventApplyStatus {
    const decision = shouldApplyConversationEvent(event, this.snapshot.conversationSeq);
    if (decision.reload) {
      if (decision.apply) {
        this.setSnapshot({ ...this.snapshot, conversationSeq: decision.nextSeq });
      }
      return "reload_required";
    }
    if (!decision.apply || event.kind === "conversation_reset") return "ignored";
    this.setSnapshot(this.computeLiveUpdate(event, decision.nextSeq));
    return "applied";
  }

  recordOutboundMessage(msg: Omit<TrackedOutboundMessage, "matchedBlockId">): void {
    if (this.snapshot.trackedMessages.some((m) => m.messageId === msg.messageId)) return;
    this.setSnapshot({
      ...this.snapshot,
      trackedMessages: [...this.snapshot.trackedMessages, { ...msg, matchedBlockId: null }],
      liveAppendVersion: this.snapshot.liveAppendVersion + 1,
    });
  }

  setLoadingOlder(loading: boolean): void {
    if (this.snapshot.loadingOlder === loading) return;
    this.setSnapshot({ ...this.snapshot, loadingOlder: loading });
  }

  setError(code: BoardApiErrorCode | null): void {
    if (this.snapshot.errorCode === code) return;
    this.setSnapshot({ ...this.snapshot, errorCode: code });
  }

  reset(): void {
    this.setSnapshot(INITIAL_SNAPSHOT);
  }
}

export function createConversationStore(): ConversationStore {
  return new ConversationStoreImpl();
}
