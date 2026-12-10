import {
  ConversationBlockSchema,
  type AgentId,
  type ConversationBlock,
  type ConversationBlockId,
  type ConversationSessionId,
  type OutboundMessageId,
  type ToolCallBlock,
} from "@orca-board/contract";
import { makeBlockId } from "../adapters/block-sanitizer.ts";
import {
  CONSECUTIVE_UNREADABLE_FALLBACK_THRESHOLD,
  type ParsedLineEffect,
  type ProviderConversationReader,
} from "../adapters/conversation-types.ts";
import type { JsonlLineSlice } from "../adapters/jsonl-cursor-reader.ts";
import type { ConversationOutputStore } from "./conversation-output-store.ts";
import type { DeliveryMatcher } from "./delivery-matcher.ts";

export interface DeliveryMatchHit {
  readonly messageId: OutboundMessageId;
  readonly matchedBlockId: ConversationBlockId;
}

export interface BlockStreamState {
  readonly blocks: ConversationBlock[];
  readonly blockStartOffsets: number[];
  readonly toolIndexById: Map<string, number>;
  readonly pendingToolIndices: number[];
  lastSlashCommandBlockId: ConversationBlockId | null;
  consecutiveUnreadable: number;
  maxConsecutiveUnreadable: number;
  unreadableTotal: number;
  validBlockCount: number;
  latestTitle: string | null;
}

export function createBlockStreamState(): BlockStreamState {
  return {
    blocks: [],
    blockStartOffsets: [],
    toolIndexById: new Map(),
    pendingToolIndices: [],
    lastSlashCommandBlockId: null,
    consecutiveUnreadable: 0,
    maxConsecutiveUnreadable: 0,
    unreadableTotal: 0,
    validBlockCount: 0,
    latestTitle: null,
  };
}

export function shouldFallbackToTerminal(state: BlockStreamState): boolean {
  if (state.maxConsecutiveUnreadable >= CONSECUTIVE_UNREADABLE_FALLBACK_THRESHOLD) {
    return true;
  }
  return state.unreadableTotal >= 3 && state.validBlockCount === 0;
}

function recordUnreadableLine(
  state: BlockStreamState,
  sessionId: ConversationSessionId,
  lineStartOffset: number,
  appended: ConversationBlock[],
  updated: ConversationBlock[],
): void {
  state.lastSlashCommandBlockId = null;
  state.consecutiveUnreadable += 1;
  state.unreadableTotal += 1;
  if (state.consecutiveUnreadable > state.maxConsecutiveUnreadable) {
    state.maxConsecutiveUnreadable = state.consecutiveUnreadable;
  }
  const lastIdx = state.blocks.length - 1;
  const lastBlock = lastIdx >= 0 ? state.blocks[lastIdx] : undefined;
  if (lastBlock !== undefined && lastBlock.kind === "unreadable") {
    const merged = ConversationBlockSchema.parse({
      ...lastBlock,
      count: lastBlock.count + 1,
    });
    replaceBlockAndRecordUpdate(state, lastIdx, merged, appended, updated);
    return;
  }
  const fresh = ConversationBlockSchema.parse({
    kind: "unreadable",
    id: makeBlockId("unr", lineStartOffset, 0),
    sessionId,
    timestamp: null,
    count: 1,
  });
  state.blocks.push(fresh);
  state.blockStartOffsets.push(lineStartOffset);
  appended.push(fresh);
}

function replaceBlockAndRecordUpdate(
  state: BlockStreamState,
  targetIdx: number,
  nextBlock: ConversationBlock,
  appended: ConversationBlock[],
  updated: ConversationBlock[],
): void {
  state.blocks[targetIdx] = nextBlock;
  const appIdx = appended.findIndex((b) => b.id === nextBlock.id);
  if (appIdx >= 0) {
    appended[appIdx] = nextBlock;
  } else {
    updated.push(nextBlock);
  }
}

function applyToolUpdateAtIndex(
  state: BlockStreamState,
  targetIdx: number,
  eff: Extract<ParsedLineEffect, { readonly kind: "update_tool" | "update_last_pending_tool" }>,
  appended: ConversationBlock[],
  updated: ConversationBlock[],
): void {
  const existing = state.blocks[targetIdx];
  if (existing === undefined || existing.kind !== "tool_call") return;
  const nextTool: ToolCallBlock = {
    ...existing,
    status: eff.status,
    outputPreview: eff.outputPreview,
    outputTruncated: eff.outputTruncated,
    outputTotalBytes: eff.outputTotalBytes,
    outputId: eff.outputId,
  };
  replaceBlockAndRecordUpdate(state, targetIdx, nextTool, appended, updated);
}

function applyAttachLoadedSkill(
  state: BlockStreamState,
  skillName: string,
  appended: ConversationBlock[],
  updated: ConversationBlock[],
): void {
  state.consecutiveUnreadable = 0;
  const lastIdx = state.blocks.length - 1;
  const lastBlock = lastIdx >= 0 ? state.blocks[lastIdx] : undefined;
  if (
    lastBlock !== undefined &&
    lastBlock.kind === "owner_message" &&
    state.lastSlashCommandBlockId === lastBlock.id
  ) {
    const nextOwner = ConversationBlockSchema.parse({
      ...lastBlock,
      loadedSkill: skillName,
    });
    replaceBlockAndRecordUpdate(state, lastIdx, nextOwner, appended, updated);
  }
  state.lastSlashCommandBlockId = null;
}

function applyAppendEffect(params: {
  readonly eff: Extract<ParsedLineEffect, { readonly kind: "append" }>;
  readonly state: BlockStreamState;
  readonly agentId: AgentId;
  readonly sessionId: ConversationSessionId;
  readonly lineStartOffset: number;
  readonly deliveryMatcher: DeliveryMatcher | null;
  readonly nowMs: number;
  readonly appended: ConversationBlock[];
  readonly matchedDeliveries: DeliveryMatchHit[];
}): void {
  const { eff, state } = params;
  state.consecutiveUnreadable = 0;
  state.validBlockCount += 1;
  let block = eff.block;
  if (
    block.kind === "owner_message" &&
    params.deliveryMatcher !== null &&
    eff.rawOwnerText !== undefined
  ) {
    const matchedId = params.deliveryMatcher.matchOwnerText({
      agentId: params.agentId,
      sessionId: params.sessionId,
      lineStartOffset: params.lineStartOffset,
      rawOwnerText: eff.rawOwnerText,
      observedImageCount: block.imageCount,
      nowMs: params.nowMs,
    });
    if (matchedId !== null) {
      block = { ...block, deliveryState: "read", outboundMessageId: matchedId };
      params.matchedDeliveries.push({ messageId: matchedId, matchedBlockId: block.id });
    }
  }
  const idx = state.blocks.length;
  state.blocks.push(block);
  state.blockStartOffsets.push(params.lineStartOffset);
  state.lastSlashCommandBlockId =
    block.kind === "owner_message" && eff.isSlashCommand === true
      ? block.id
      : null;
  if (block.kind === "tool_call") {
    state.toolIndexById.set(block.toolCallId, idx);
    state.pendingToolIndices.push(idx);
  }
  params.appended.push(block);
}

function applySingleEffect(params: {
  readonly eff: ParsedLineEffect;
  readonly state: BlockStreamState;
  readonly agentId: AgentId;
  readonly sessionId: ConversationSessionId;
  readonly lineStartOffset: number;
  readonly deliveryMatcher: DeliveryMatcher | null;
  readonly nowMs: number;
  readonly appended: ConversationBlock[];
  readonly updated: ConversationBlock[];
  readonly matchedDeliveries: DeliveryMatchHit[];
}): void {
  const { eff, state } = params;
  switch (eff.kind) {
    case "ignore":
      return;
    case "title":
      state.latestTitle = eff.title;
      return;
    case "unreadable":
      recordUnreadableLine(state, params.sessionId, params.lineStartOffset, params.appended, params.updated);
      return;
    case "append":
      applyAppendEffect({ ...params, eff });
      return;
    case "attach_loaded_skill":
      applyAttachLoadedSkill(state, eff.skillName, params.appended, params.updated);
      return;
    case "update_tool": {
      state.lastSlashCommandBlockId = null;
      state.consecutiveUnreadable = 0;
      const targetIdx = state.toolIndexById.get(eff.toolCallId);
      if (targetIdx !== undefined) {
        applyToolUpdateAtIndex(state, targetIdx, eff, params.appended, params.updated);
      }
      return;
    }
    case "update_last_pending_tool": {
      state.lastSlashCommandBlockId = null;
      state.consecutiveUnreadable = 0;
      const targetIdx = state.pendingToolIndices.shift();
      if (targetIdx !== undefined) {
        applyToolUpdateAtIndex(state, targetIdx, eff, params.appended, params.updated);
      }
      return;
    }
  }
}

export function applyJsonlLinesToState(params: {
  readonly lines: readonly JsonlLineSlice[];
  readonly state: BlockStreamState;
  readonly reader: ProviderConversationReader;
  readonly agentId: AgentId;
  readonly sessionId: ConversationSessionId;
  readonly filePath: string;
  readonly fullFilePath: string | null;
  readonly outputStore: ConversationOutputStore;
  readonly deliveryMatcher: DeliveryMatcher | null;
  readonly homeDir?: string;
  readonly nowMs: number;
}): {
  readonly appended: readonly ConversationBlock[];
  readonly updated: readonly ConversationBlock[];
  readonly matchedDeliveries: readonly DeliveryMatchHit[];
} {
  const appended: ConversationBlock[] = [];
  const updated: ConversationBlock[] = [];
  const matchedDeliveries: DeliveryMatchHit[] = [];

  for (const line of params.lines) {
    if (line.oversized) {
      recordUnreadableLine(params.state, params.sessionId, line.startOffset, appended, updated);
      continue;
    }
    const effects = params.reader.parseLine(line.text, {
      sessionId: params.sessionId,
      byteOffset: line.startOffset,
      filePath: params.filePath,
      fullFilePath: params.fullFilePath,
      ...(params.homeDir !== undefined ? { homeDir: params.homeDir } : {}),
      registerOutput: (ref) => params.outputStore.register(params.agentId, ref),
    });
    for (const eff of effects) {
      applySingleEffect({
        eff,
        state: params.state,
        agentId: params.agentId,
        sessionId: params.sessionId,
        lineStartOffset: line.startOffset,
        deliveryMatcher: params.deliveryMatcher,
        nowMs: params.nowMs,
        appended,
        updated,
        matchedDeliveries,
      });
    }
  }
  return { appended, updated, matchedDeliveries };
}
