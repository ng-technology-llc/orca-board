import type {
  ConversationBlock,
  ConversationBlockId,
  ConversationCursor,
  ConversationDeliveryUpdatedEvent,
  ConversationFallbackReason,
  ConversationSessionId,
  MessageDeliveryState,
  OutboundMessageId,
  TerminalId,
} from "@orca-board/contract";
import type { BoardApiErrorCode } from "./api-client.ts";

export interface TrackedOutboundMessage {
  readonly messageId: OutboundMessageId;
  readonly text: string;
  readonly imageCount: number;
  readonly sentAt: string;
  readonly deliveryState: MessageDeliveryState;
  readonly matchedBlockId: ConversationBlockId | null;
}

export type ConversationViewMode =
  | "loading"
  | "empty"
  | "conversation"
  | "terminal_fallback";

export interface ConversationStoreSnapshot {
  readonly mode: ConversationViewMode;
  readonly sessionId: ConversationSessionId | null;
  readonly isCurrentSession: boolean;
  readonly hasPreviousSessions: boolean;
  readonly conversationSeq: number | null;
  readonly blocks: readonly ConversationBlock[];
  readonly olderCursor: ConversationCursor | null;
  readonly hasMoreOlder: boolean;
  readonly fallbackReason: ConversationFallbackReason | null;
  readonly fallbackTerminalId: TerminalId | null;
  readonly trackedMessages: readonly TrackedOutboundMessage[];
  readonly deliveryByBlockId: Readonly<Record<string, MessageDeliveryState>>;
  readonly loadingOlder: boolean;
  readonly errorCode: BoardApiErrorCode | null;
  readonly liveAppendVersion: number;
}

export function mergePrependedBlocks(
  older: readonly ConversationBlock[],
  existing: readonly ConversationBlock[],
): readonly ConversationBlock[] {
  const existingIds = new Set(existing.map((b) => b.id));
  const uniqueOlder = older.filter((b) => !existingIds.has(b.id));
  return [...uniqueOlder, ...existing];
}

export function mergeAppendedBlocks(
  existing: readonly ConversationBlock[],
  appended: readonly ConversationBlock[],
): readonly ConversationBlock[] {
  const indexById = new Map<string, number>();
  for (let i = 0; i < existing.length; i += 1) {
    const item = existing[i];
    if (item !== undefined) indexById.set(item.id, i);
  }
  const next = [...existing];
  for (const block of appended) {
    const idx = indexById.get(block.id);
    if (idx !== undefined) {
      next[idx] = block;
    } else {
      indexById.set(block.id, next.length);
      next.push(block);
    }
  }
  return next;
}

export function reconcileTrackedWithBlocks(
  tracked: readonly TrackedOutboundMessage[],
  blocks: readonly ConversationBlock[],
  deliveryByBlockId: Readonly<Record<string, MessageDeliveryState>>,
): {
  readonly tracked: readonly TrackedOutboundMessage[];
  readonly deliveryByBlockId: Readonly<Record<string, MessageDeliveryState>>;
} {
  const matchedByOutbound = new Map<string, ConversationBlockId>();
  for (const block of blocks) {
    if (block.kind === "owner_message" && block.outboundMessageId !== undefined) {
      matchedByOutbound.set(block.outboundMessageId, block.id);
    }
  }
  let nextDelivery = deliveryByBlockId;
  const remaining: TrackedOutboundMessage[] = [];
  for (const item of tracked) {
    const matchedId = item.matchedBlockId ?? matchedByOutbound.get(item.messageId) ?? null;
    if (matchedId !== null && blocks.some((b) => b.id === matchedId)) {
      nextDelivery = { ...nextDelivery, [matchedId]: "read" };
      continue;
    }
    remaining.push(matchedId !== null ? { ...item, matchedBlockId: matchedId } : item);
  }
  return { tracked: remaining, deliveryByBlockId: nextDelivery };
}

export function applyDeliveryUpdatedEvent(
  snapshot: ConversationStoreSnapshot,
  event: ConversationDeliveryUpdatedEvent,
  nextSeq: number | null,
): ConversationStoreSnapshot {
  const nextDelivery =
    event.matchedBlockId !== null
      ? { ...snapshot.deliveryByBlockId, [event.matchedBlockId]: event.deliveryState }
      : snapshot.deliveryByBlockId;
  const blockAlreadyPresent =
    event.matchedBlockId !== null &&
    snapshot.blocks.some((b) => b.id === event.matchedBlockId);
  const nextTracked = snapshot.trackedMessages.flatMap((item) => {
    if (item.messageId !== event.messageId) return [item];
    if (event.deliveryState === "read" && blockAlreadyPresent) return [];
    return [
      {
        ...item,
        deliveryState: event.deliveryState,
        matchedBlockId: event.matchedBlockId,
      },
    ];
  });
  return {
    ...snapshot,
    conversationSeq: nextSeq,
    trackedMessages: nextTracked,
    deliveryByBlockId: nextDelivery,
    errorCode: null,
  };
}
