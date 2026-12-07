import {
  CONVERSATION_DEFAULT_PAGE_LIMIT,
  type AgentId,
  type ConversationBlock,
  type ConversationEvent,
  type ConversationFallbackReason,
  type ConversationSessionId,
  type GetConversationInput,
  type GetConversationOutput,
  type GetConversationOutputOutput,
  type Identity,
  type ListConversationSessionsOutput,
  type MachineCode,
  type OutputRefId,
} from "@orca-board/contract";
import type { LocatedSession, ProviderConversationReader } from "../adapters/conversation-types.ts";
import { readBackwardJsonlChunk, type JsonlLineSlice } from "../adapters/jsonl-cursor-reader.ts";
import type { FileSliceReaderPort } from "../adapters/local-file-slice-reader.ts";
import { RemoteMachineExecError } from "../adapters/remote-file-slice-reader.ts";
import type { StoredConversationSession } from "../adapters/sqlite-store.ts";
import type { AgentRuntimeTarget } from "./board-service.ts";
import type { ConversationOutputStore } from "./conversation-output-store.ts";
import {
  applyJsonlLinesToState,
  createBlockStreamState,
  shouldFallbackToTerminal,
} from "./conversation-parser.ts";
import type { CursorSigner } from "./cursor-signer.ts";

const INITIAL_BACKWARD_CHUNK_BYTES = 256 * 1024;
const MAX_BACKWARD_CHUNK_BYTES = 2 * 1024 * 1024;
const MAX_BACKWARD_SCAN_ROUNDS = 12;

export type ConversationErrorResult =
  | { readonly ok: false; readonly code: "FORBIDDEN"; readonly identity: Identity["kind"]; readonly procedure: string }
  | { readonly ok: false; readonly code: "AGENT_NOT_FOUND"; readonly agentId: AgentId }
  | { readonly ok: false; readonly code: "CONVERSATION_SESSION_NOT_FOUND"; readonly agentId: AgentId; readonly sessionId: ConversationSessionId }
  | { readonly ok: false; readonly code: "CONVERSATION_OUTPUT_NOT_FOUND"; readonly agentId: AgentId; readonly outputId: OutputRefId }
  | { readonly ok: false; readonly code: "INVALID_CURSOR"; readonly field: string }
  | { readonly ok: false; readonly code: "MACHINE_UNREACHABLE"; readonly machineCode: MachineCode };

export type GetConversationResult =
  | { readonly ok: true; readonly output: GetConversationOutput }
  | ConversationErrorResult;

export type ListSessionsResult =
  | { readonly ok: true; readonly output: ListConversationSessionsOutput }
  | ConversationErrorResult;

export type GetOutputResult =
  | { readonly ok: true; readonly output: GetConversationOutputOutput }
  | ConversationErrorResult;

export type SubscribeConversationResult =
  | { readonly ok: true; readonly stream: AsyncGenerator<ConversationEvent, void, void> }
  | ConversationErrorResult;

export function toStoredSessionsSummary(sessions: readonly StoredConversationSession[]): ListConversationSessionsOutput["sessions"] {
  return sessions.map((s) => ({ sessionId: s.sessionId, order: s.order, startedAt: s.startedAt, lastActivityAt: s.lastActivityAt, title: s.title, isCurrent: s.isCurrent }));
}

export function buildEmptyConversationOutput(params: {
  readonly agentId: AgentId; readonly serverTime: string; readonly conversationSeq: number; readonly hasPreviousSessions: boolean;
}): GetConversationOutput {
  return { mode: "empty", agentId: params.agentId, serverTime: params.serverTime, conversationSeq: params.conversationSeq, hasPreviousSessions: params.hasPreviousSessions, sessionId: null, isCurrentSession: true, blocks: [], olderCursor: null, hasMoreOlder: false };
}

export function buildFallbackConversationOutput(params: {
  readonly agentId: AgentId; readonly terminalId: AgentRuntimeTarget["summary"]["terminalId"]; readonly serverTime: string;
  readonly conversationSeq: number; readonly hasPreviousSessions: boolean; readonly sessionId: ConversationSessionId | null;
  readonly isCurrentSession: boolean; readonly fallbackReason: ConversationFallbackReason;
}): GetConversationOutput {
  return { mode: "terminal_fallback", agentId: params.agentId, serverTime: params.serverTime, conversationSeq: params.conversationSeq, hasPreviousSessions: params.hasPreviousSessions, sessionId: params.sessionId, isCurrentSession: params.isCurrentSession, fallbackReason: params.fallbackReason, terminalId: params.terminalId };
}

interface BackwardPageOutcome {
  readonly exists: boolean;
  readonly fallbackUnreadable: boolean;
  readonly blocks: readonly ConversationBlock[];
  readonly olderByteOffset: number | null;
  readonly latestTitle: string | null;
}

function evaluateBackwardRound(params: {
  readonly lines: readonly JsonlLineSlice[];
  readonly earliestOffset: number;
  readonly limit: number;
  readonly providerReader: ProviderConversationReader;
  readonly agentId: AgentId;
  readonly sessionId: ConversationSessionId;
  readonly filePath: string;
  readonly fullFilePath: string | null;
  readonly outputStore: ConversationOutputStore;
  readonly homeDir?: string;
  readonly nowMs: number;
}): BackwardPageOutcome | null {
  const state = createBlockStreamState();
  applyJsonlLinesToState({
    lines: params.lines,
    state,
    reader: params.providerReader,
    agentId: params.agentId,
    sessionId: params.sessionId,
    filePath: params.filePath,
    fullFilePath: params.fullFilePath,
    outputStore: params.outputStore,
    deliveryMatcher: null,
    ...(params.homeDir !== undefined ? { homeDir: params.homeDir } : {}),
    nowMs: params.nowMs,
  });
  if (shouldFallbackToTerminal(state)) {
    return { exists: true, fallbackUnreadable: true, blocks: [], olderByteOffset: null, latestTitle: state.latestTitle };
  }
  if (state.blocks.length < params.limit && params.earliestOffset > 0) {
    return null;
  }
  const startIdx = Math.max(0, state.blocks.length - params.limit);
  const firstBlockOffset = state.blockStartOffsets[startIdx] ?? params.earliestOffset;
  const hasMore = startIdx > 0 || params.earliestOffset > 0;
  return {
    exists: true,
    fallbackUnreadable: false,
    blocks: state.blocks.slice(startIdx),
    olderByteOffset: hasMore ? firstBlockOffset : null,
    latestTitle: state.latestTitle,
  };
}

async function scanBackwardPage(params: {
  readonly fileReader: FileSliceReaderPort;
  readonly providerReader: ProviderConversationReader;
  readonly agentId: AgentId;
  readonly session: LocatedSession;
  readonly endByteOffset: number | null;
  readonly limit: number;
  readonly outputStore: ConversationOutputStore;
  readonly homeDir?: string;
  readonly nowMs: number;
}): Promise<BackwardPageOutcome> {
  const chunks: JsonlLineSlice[][] = [];
  let cursorEnd = params.endByteOffset;
  let chunkBytes = INITIAL_BACKWARD_CHUNK_BYTES;
  let earliestOffset = 0;

  for (let round = 0; round < MAX_BACKWARD_SCAN_ROUNDS; round += 1) {
    const chunk = await readBackwardJsonlChunk(
      params.fileReader,
      params.session.filePath,
      cursorEnd,
      chunkBytes,
    );
    if (!chunk.exists) {
      return { exists: false, fallbackUnreadable: false, blocks: [], olderByteOffset: null, latestTitle: null };
    }
    earliestOffset = chunk.chunkStartOffset;
    if (chunk.lines.length > 0) chunks.unshift([...chunk.lines]);
    const evaluated = evaluateBackwardRound({
      lines: chunks.flat(),
      earliestOffset,
      limit: params.limit,
      providerReader: params.providerReader,
      agentId: params.agentId,
      sessionId: params.session.sessionId,
      filePath: params.session.filePath,
      fullFilePath: params.session.fullFilePath,
      outputStore: params.outputStore,
      ...(params.homeDir !== undefined ? { homeDir: params.homeDir } : {}),
      nowMs: params.nowMs,
    });
    if (evaluated !== null) return evaluated;
    cursorEnd = earliestOffset;
    chunkBytes = Math.min(MAX_BACKWARD_CHUNK_BYTES, chunkBytes * 2);
  }
  return {
    exists: true,
    fallbackUnreadable: false,
    blocks: [],
    olderByteOffset: earliestOffset > 0 ? earliestOffset : null,
    latestTitle: null,
  };
}

function formatBackwardPageResult(params: {
  readonly page: BackwardPageOutcome;
  readonly input: GetConversationInput;
  readonly runtime: AgentRuntimeTarget;
  readonly session: LocatedSession;
  readonly isCurrent: boolean;
  readonly cursorSigner: CursorSigner;
  readonly conversationSeq: number;
  readonly hasPreviousSessions: boolean;
  readonly nowIso: string;
  readonly onTitle: (title: string) => void;
}): GetConversationResult {
  const { page } = params;
  if (!page.exists) {
    return params.isCurrent
      ? { ok: true, output: buildEmptyConversationOutput({ agentId: params.input.agentId, serverTime: params.nowIso, conversationSeq: params.conversationSeq, hasPreviousSessions: params.hasPreviousSessions }) }
      : { ok: true, output: buildFallbackConversationOutput({ agentId: params.input.agentId, terminalId: params.runtime.summary.terminalId, serverTime: params.nowIso, conversationSeq: params.conversationSeq, hasPreviousSessions: params.hasPreviousSessions, sessionId: params.session.sessionId, isCurrentSession: false, fallbackReason: "file_unavailable" }) };
  }
  if (page.latestTitle !== null) params.onTitle(page.latestTitle);
  if (page.fallbackUnreadable) {
    return {
      ok: true,
      output: buildFallbackConversationOutput({
        agentId: params.input.agentId,
        terminalId: params.runtime.summary.terminalId,
        serverTime: params.nowIso,
        conversationSeq: params.conversationSeq,
        hasPreviousSessions: params.hasPreviousSessions,
        sessionId: params.session.sessionId,
        isCurrentSession: params.isCurrent,
        fallbackReason: "unreadable_format",
      }),
    };
  }
  const olderCursor =
    page.olderByteOffset !== null
      ? params.cursorSigner.sign(
          { scope: "conversation", agentId: params.input.agentId, sessionId: params.session.sessionId },
          page.olderByteOffset,
        )
      : null;
  return {
    ok: true,
    output: {
      mode: "conversation",
      agentId: params.input.agentId,
      serverTime: params.nowIso,
      conversationSeq: params.conversationSeq,
      hasPreviousSessions: params.hasPreviousSessions,
      sessionId: params.session.sessionId,
      isCurrentSession: params.isCurrent,
      blocks: [...page.blocks],
      olderCursor,
      hasMoreOlder: olderCursor !== null,
    },
  };
}

export async function loadSessionConversationPage(params: {
  readonly input: GetConversationInput;
  readonly runtime: AgentRuntimeTarget;
  readonly session: LocatedSession;
  readonly isCurrent: boolean;
  readonly fileReader: FileSliceReaderPort;
  readonly providerReader: ProviderConversationReader;
  readonly outputStore: ConversationOutputStore;
  readonly cursorSigner: CursorSigner;
  readonly conversationSeq: number;
  readonly hasPreviousSessions: boolean;
  readonly nowIso: string;
  readonly nowMs: number;
  readonly homeDir?: string;
  readonly onTitle: (title: string) => void;
}): Promise<GetConversationResult> {
  let endByteOffset: number | null = null;
  if (params.input.beforeCursor !== undefined) {
    const verified = params.cursorSigner.verify(params.input.beforeCursor, {
      scope: "conversation",
      agentId: params.input.agentId,
      sessionId: params.session.sessionId,
    });
    if (!verified.ok) return { ok: false, code: "INVALID_CURSOR", field: "beforeCursor" };
    endByteOffset = verified.offsetBytes;
  }
  let page: BackwardPageOutcome;
  try {
    page = await scanBackwardPage({
      fileReader: params.fileReader,
      providerReader: params.providerReader,
      agentId: params.input.agentId,
      session: params.session,
      endByteOffset,
      limit: params.input.limit ?? CONVERSATION_DEFAULT_PAGE_LIMIT,
      outputStore: params.outputStore,
      ...(params.homeDir !== undefined ? { homeDir: params.homeDir } : {}),
      nowMs: params.nowMs,
    });
  } catch (err: unknown) {
    if (err instanceof RemoteMachineExecError) {
      return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: err.machineCode };
    }
    throw err;
  }
  return formatBackwardPageResult({ ...params, page });
}
