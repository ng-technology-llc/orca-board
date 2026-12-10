import { parseJson } from "@orca-board/contract";
import { cleanClaudeOwnerText, stripAgyUserWrappers } from "@orca-board/host-runtime";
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

const ClaudeContentItemSchema = z.object({
  type: z.string().min(1),
  text: z.string().optional(),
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

function extractClaudeOwnerTextFromArray(items: readonly unknown[]): string | null {
  const textParts: string[] = [];
  for (const rawItem of items) {
    const parsed = ClaudeContentItemSchema.safeParse(rawItem);
    if (!parsed.success) continue;
    if (parsed.data.type !== "text" || parsed.data.text === undefined) continue;
    const cleaned = cleanClaudeOwnerText(parsed.data.text);
    if (cleaned !== null) {
      textParts.push(cleaned);
    }
  }
  const combined = textParts.join("\n").trim();
  return combined.length > 0 ? combined : null;
}

function extractClaudeOwnerMessageFromLine(line: string): string | null {
  const rec = parseLineQuietly(line, ClaudeConversationRecordSchema);
  if (
    rec === null ||
    rec.isMeta === true ||
    rec.isSidechain === true ||
    rec.isCompactSummary === true ||
    rec.type !== "user"
  ) {
    return null;
  }
  const content = rec.message?.["content"] ?? rec.content;
  if (typeof content === "string") {
    return cleanClaudeOwnerText(content);
  }
  if (Array.isArray(content)) {
    return extractClaudeOwnerTextFromArray(content);
  }
  return null;
}

function extractAgyOwnerMessageFromLine(line: string): string | null {
  const step = parseLineQuietly(line, AgyConversationStepSchema);
  if (step === null || step.type !== "USER_INPUT") {
    return null;
  }
  const stripped = stripAgyUserWrappers(step.content ?? "").trim();
  return stripped.length > 0 ? stripped : null;
}

function extractOwnerMessageFromLine(
  format: OwnerQuoteConversationFormat,
  line: string,
): string | null {
  switch (format) {
    case "claude_code":
      return extractClaudeOwnerMessageFromLine(line);
    case "agy":
      return extractAgyOwnerMessageFromLine(line);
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
