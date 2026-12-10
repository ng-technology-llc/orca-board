import { parseJson } from "@orca-board/contract";
import {
  extractAgyOwnerMessageFromStep,
  extractClaudeOwnerMessageFromRecord,
} from "@orca-board/host-runtime";
import { z } from "zod";

export type OwnerQuoteConversationFormat = "claude_code" | "agy";

export const OWNER_QUOTE_ROLE_MARKER = "[orca-board:role]";
const HC_OPENING_TAG_RE = /^<hc(?:\s+[^>]*)?>/iu;

export interface ExtractedConversationLine {
  readonly ownerMessage: string | null;
  readonly timestampMs: number | null;
  readonly sessionId: string | null;
  readonly cwd: string | null;
}

const ClaudeConversationRecordSchema = z.object({
  type: z.string().min(1),
  isMeta: z.boolean().optional(),
  isSidechain: z.boolean().optional(),
  isCompactSummary: z.boolean().optional(),
  timestamp: z.unknown().optional(),
  sessionId: z.string().optional(),
  cwd: z.string().optional(),
  content: z.unknown().optional(),
  message: z.record(z.string(), z.unknown()).optional(),
});

const AgyConversationStepSchema = z.object({
  type: z.string().min(1),
  created_at: z.unknown().optional(),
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

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? Math.trunc(raw) : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function nonEmptyStringOrNull(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  return raw.length > 0 ? raw : null;
}

/**
 * Reports whether the first owner-authored message of a conversation begins
 * with the `[orca-board:role]` marker after stripping leading whitespace and
 * any leading `<hc ...>` transport wrapper tag.
 */
export function isRoleMarkerOwnerMessage(message: string): boolean {
  let rest = message.trimStart();
  for (let match = HC_OPENING_TAG_RE.exec(rest); match !== null; match = HC_OPENING_TAG_RE.exec(rest)) {
    rest = rest.slice(match[0].length).trimStart();
  }
  return rest.startsWith(OWNER_QUOTE_ROLE_MARKER);
}

/**
 * Extracts owner-authored message text plus per-record timestamp, session ID,
 * and working directory metadata from a single Claude Code or agy JSONL line.
 */
export function extractConversationLineDetails(
  format: OwnerQuoteConversationFormat,
  line: string,
): ExtractedConversationLine | null {
  switch (format) {
    case "claude_code": {
      const rec = parseLineQuietly(line, ClaudeConversationRecordSchema);
      if (rec === null) return null;
      return {
        ownerMessage: extractClaudeOwnerMessageFromRecord(rec),
        timestampMs: parseTimestampMs(rec.timestamp),
        sessionId: nonEmptyStringOrNull(rec.sessionId),
        cwd: nonEmptyStringOrNull(rec.cwd),
      };
    }
    case "agy": {
      const step = parseLineQuietly(line, AgyConversationStepSchema);
      if (step === null) return null;
      return {
        ownerMessage: extractAgyOwnerMessageFromStep(step),
        timestampMs: parseTimestampMs(step.created_at),
        sessionId: null,
        cwd: null,
      };
    }
  }
}

export function extractOwnerMessageFromLine(
  format: OwnerQuoteConversationFormat,
  line: string,
): string | null {
  return extractConversationLineDetails(format, line)?.ownerMessage ?? null;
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
