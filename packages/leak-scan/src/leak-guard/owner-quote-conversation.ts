import { parseJson } from "@orca-board/contract";
import {
  extractAgyOwnerMessageFromStep,
  extractClaudeOwnerMessageFromRecord,
} from "@orca-board/host-runtime";
import { z } from "zod";

export type OwnerQuoteConversationFormat = "claude_code" | "agy";

const ClaudeConversationRecordSchema = z.object({
  type: z.string().min(1),
  isMeta: z.boolean().optional(),
  isSidechain: z.boolean().optional(),
  isCompactSummary: z.boolean().optional(),
  content: z.unknown().optional(),
  message: z.record(z.string(), z.unknown()).optional(),
});

const AgyConversationStepSchema = z.object({
  type: z.string().min(1),
  content: z.string().optional(),
});

function parseLineQuietly<T>(line: string, schema: z.ZodType<T>): T | null {
  try {
    return parseJson(line, schema);
  } catch (err: unknown) {
    if (err instanceof Error) return null;
    throw err;
  }
}

export function extractOwnerMessageFromLine(
  format: OwnerQuoteConversationFormat,
  line: string,
): string | null {
  switch (format) {
    case "claude_code": {
      const rec = parseLineQuietly(line, ClaudeConversationRecordSchema);
      return rec !== null ? extractClaudeOwnerMessageFromRecord(rec) : null;
    }
    case "agy": {
      const step = parseLineQuietly(line, AgyConversationStepSchema);
      return step !== null ? extractAgyOwnerMessageFromStep(step) : null;
    }
  }
}

/**
 * Extracts owner-authored messages from a single Claude Code or agy JSONL
 * conversation transcript without requiring backend storage or remote readers.
 */
export function extractOwnerMessagesFromConversation(
  format: OwnerQuoteConversationFormat,
  content: string,
): readonly string[] {
  const messages: string[] = [];
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const extracted = extractOwnerMessageFromLine(format, trimmed);
    if (extracted !== null) {
      messages.push(extracted);
    }
  }
  return messages;
}
