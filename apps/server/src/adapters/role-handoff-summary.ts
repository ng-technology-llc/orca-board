import {
  ConversationSessionIdSchema,
  OutputRefIdSchema,
  type AgentProvider,
  type ConversationBlock,
  type RoleHandoffReason,
  type RoleKind,
} from "@orca-board/contract";
import { createAgyConversationReader } from "./agy-reader.ts";
import { createClaudeConversationReader } from "./claude-reader.ts";
import type { ParseLineContext } from "./conversation-types.ts";
import { scrubHomePaths } from "./path-scrubber.ts";

export interface BuildRoleHandoffSummaryInput {
  readonly role: RoleKind;
  readonly reason: RoleHandoffReason;
  readonly issueNumber: number | null;
  readonly planSummary?: string | null;
  readonly progressNote?: string | null;
  readonly previousProvider?: AgentProvider | null;
  readonly previousTranscriptText?: string | null;
  readonly maxRecentTurns?: number;
  readonly homeDir?: string;
}

function parseConversationBlocksForHandoff(
  provider: AgentProvider,
  rawText: string,
  homeDir: string | undefined,
): readonly ConversationBlock[] {
  const reader =
    provider === "claude_code"
      ? createClaudeConversationReader()
      : provider === "agy"
        ? createAgyConversationReader()
        : null;
  if (reader === null) return [];
  const blocks: ConversationBlock[] = [];
  const handoffSessionId = ConversationSessionIdSchema.parse("handoff-prev");
  const dummyOutputId = OutputRefIdSchema.parse("out:handoff00");
  let offset = 0;
  for (const line of rawText.split(/\r?\n/u)) {
    const ctx: ParseLineContext = {
      sessionId: handoffSessionId,
      filePath: "",
      fullFilePath: null,
      byteOffset: offset,
      ...(homeDir !== undefined ? { homeDir } : {}),
      registerOutput: () => dummyOutputId,
    };
    offset += Buffer.byteLength(line, "utf8") + 1;
    for (const effect of reader.parseLine(line, ctx)) {
      if (effect.kind === "append") {
        blocks.push(effect.block);
      }
    }
  }
  return blocks;
}

function formatBlockLineForHandoff(block: ConversationBlock): string | null {
  if (block.kind === "owner_message") {
    return `- Prompt: ${block.text.replace(/\s+/gu, " ").trim().slice(0, 280)}`;
  }
  if (block.kind === "assistant_reply") {
    return `- Reply: ${block.text.replace(/\s+/gu, " ").trim().slice(0, 320)}`;
  }
  if (block.kind === "tool_call") {
    const detail = block.summary !== null ? ` (${block.summary.slice(0, 120)})` : "";
    return `- Tool: ${block.toolName}${detail}`;
  }
  return null;
}

export function buildRoleHandoffSummary(input: BuildRoleHandoffSummaryInput): string {
  const issuePart = input.issueNumber !== null ? ` issue=#${String(input.issueNumber)}` : "";
  const lines: string[] = [
    `[ORCA HANDOFF] role=${input.role} reason=${input.reason}${issuePart}`,
  ];
  if (input.planSummary !== undefined && input.planSummary !== null && input.planSummary.trim().length > 0) {
    lines.push(`Plan: ${scrubHomePaths(input.planSummary.trim(), input.homeDir).slice(0, 500)}`);
  }
  if (input.progressNote !== undefined && input.progressNote !== null && input.progressNote.trim().length > 0) {
    lines.push(`Progress: ${scrubHomePaths(input.progressNote.trim(), input.homeDir).slice(0, 500)}`);
  }
  const hasPrevTranscript =
    input.previousProvider !== undefined &&
    input.previousProvider !== null &&
    input.previousTranscriptText !== undefined &&
    input.previousTranscriptText !== null &&
    input.previousTranscriptText.trim().length > 0;
  if (hasPrevTranscript) {
    const blocks = parseConversationBlocksForHandoff(
      input.previousProvider,
      input.previousTranscriptText,
      input.homeDir,
    );
    const maxItems = Math.max(1, (input.maxRecentTurns ?? 4) * 2);
    const recent = blocks
      .map(formatBlockLineForHandoff)
      .filter((entry): entry is string => entry !== null)
      .slice(-maxItems);
    if (recent.length > 0) {
      lines.push("Recent turns from previous session:");
      lines.push(...recent);
    }
  }
  return scrubHomePaths(lines.join("\n"), input.homeDir);
}
