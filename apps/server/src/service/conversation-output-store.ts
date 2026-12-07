import { createHash } from "node:crypto";
import {
  OutputRefIdSchema,
  type AgentId,
  type ConversationSessionId,
  type OutputRefId,
} from "@orca-board/contract";
import type { OutputSourceRef } from "../adapters/conversation-types.ts";

export interface RegisteredOutputEntry {
  readonly outputId: OutputRefId;
  readonly agentId: AgentId;
  readonly sessionId: ConversationSessionId;
  readonly ref: OutputSourceRef;
}

const DEFAULT_MAX_ENTRIES = 2000;

function deriveOutputFingerprint(
  agentId: AgentId,
  ref: OutputSourceRef,
): OutputRefId {
  const hash = createHash("sha256");
  hash.update(agentId);
  hash.update("\0");
  hash.update(ref.sessionId);
  hash.update("\0");
  hash.update(ref.kind);
  hash.update("\0");
  switch (ref.kind) {
    case "inline":
      hash.update(String(ref.content.length));
      hash.update("\0");
      hash.update(ref.content.slice(0, 2048));
      hash.update(ref.content.slice(-1024));
      break;
    case "agy_full_line":
      hash.update(`${ref.fullFilePath}:${String(ref.stepIndex)}:${ref.field}:${String(ref.toolCallIndex ?? -1)}`);
      break;
    case "claude_tool_result_file":
      hash.update(ref.filePath);
      break;
  }
  return OutputRefIdSchema.parse(`out_${hash.digest("hex").slice(0, 24)}`);
}

export class ConversationOutputStore {
  private readonly entries = new Map<OutputRefId, RegisteredOutputEntry>();
  private readonly maxEntries: number;

  constructor(maxEntries = DEFAULT_MAX_ENTRIES) {
    this.maxEntries = maxEntries;
  }

  register(agentId: AgentId, ref: OutputSourceRef): OutputRefId {
    const outputId = deriveOutputFingerprint(agentId, ref);
    if (this.entries.has(outputId)) {
      this.entries.delete(outputId);
    }
    this.entries.set(outputId, {
      outputId,
      agentId,
      sessionId: ref.sessionId,
      ref,
    });
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
    return outputId;
  }

  lookup(
    agentId: AgentId,
    outputId: OutputRefId,
    sessionId?: ConversationSessionId,
  ): RegisteredOutputEntry | null {
    const entry = this.entries.get(outputId);
    if (entry === undefined || entry.agentId !== agentId) {
      return null;
    }
    if (sessionId !== undefined && entry.sessionId !== sessionId) {
      return null;
    }
    return entry;
  }

  deleteForAgent(agentId: AgentId): void {
    for (const [id, entry] of [...this.entries.entries()]) {
      if (entry.agentId === agentId) {
        this.entries.delete(id);
      }
    }
  }
}

/**
 * Slices a UTF-8 string cleanly by byte offset and maximum byte budget without
 * splitting multi-byte UTF-8 code points across chunk boundaries.
 */
export function sliceUtf8TextByBytes(
  fullText: string,
  byteOffset: number,
  maxBytes: number,
): {
  readonly content: string;
  readonly byteOffset: number;
  readonly totalBytes: number;
  readonly nextOffset: number;
  readonly hasMore: boolean;
} {
  const buf = Buffer.from(fullText, "utf8");
  const totalBytes = buf.length;
  const start = Math.max(0, Math.min(totalBytes, Math.floor(byteOffset)));
  if (start >= totalBytes) {
    return { content: "", byteOffset: start, totalBytes, nextOffset: start, hasMore: false };
  }
  let end = Math.min(totalBytes, start + Math.max(1, Math.floor(maxBytes)));
  // Back up if `end` lands in the middle of a multi-byte UTF-8 continuation sequence (10xxxxxx)
  if (end < totalBytes) {
    while (end > start && ((buf[end] ?? 0) & 0xc0) === 0x80) {
      end -= 1;
    }
    if (end === start) {
      // Advance past a single code point if maxBytes was smaller than 1 char
      end = Math.min(totalBytes, start + 1);
      while (end < totalBytes && ((buf[end] ?? 0) & 0xc0) === 0x80) {
        end += 1;
      }
    }
  }
  return {
    content: buf.subarray(start, end).toString("utf8"),
    byteOffset: start,
    totalBytes,
    nextOffset: end,
    hasMore: end < totalBytes,
  };
}
