import { basename, dirname, join } from "node:path";
import {
  ConversationBlockSchema,
  type OutputRefId,
} from "@orca-board/contract";
import { z } from "zod";
import {
  extractFileEditDiff,
  extractToolSummary,
  makeBlockId,
  truncateConversationText,
  truncateToolInput,
  truncateToolOutput,
} from "./block-sanitizer.ts";
import type { ParseLineContext, ParsedLineEffect } from "./conversation-types.ts";

const LOCAL_COMMAND_BLOCK_RE =
  /^\s*<(local-command-[a-z0-9-]+|command-name|command-message|command-args)\b[^>]*>[\s\S]*<\/\1>\s*$/iu;
const LOCAL_COMMAND_MULTI_BLOCK_RE =
  /^(?:\s*<(local-command-[a-z0-9-]+|command-name|command-message|command-args)\b[^>]*>[\s\S]*?<\/\1>\s*)+$/iu;
const SYSTEM_REMINDER_RE = /<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/giu;

function isLocalCommandWrapperBlock(text: string): boolean {
  return LOCAL_COMMAND_BLOCK_RE.test(text) || LOCAL_COMMAND_MULTI_BLOCK_RE.test(text);
}

function stripClaudeSystemReminders(text: string): string {
  return text.replace(SYSTEM_REMINDER_RE, "").trim();
}

const TOOL_RESULT_FILE_MARKER =
  /tool-results\/([A-Za-z0-9._-]{1,128}\.txt)\b/u;

const ClaudeContentItemSchema = z.object({
  type: z.string().min(1),
  text: z.string().optional(),
  thinking: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  input: z.record(z.string(), z.unknown()).optional(),
  tool_use_id: z.string().optional(),
  content: z.unknown().optional(),
  is_error: z.boolean().optional(),
});

type ClaudeContentItem = z.infer<typeof ClaudeContentItemSchema>;

export function extractTextFromClaudeContent(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (!Array.isArray(value)) {
    return "";
  }
  const parts: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      parts.push(item);
      continue;
    }
    const parsed = ClaudeContentItemSchema.safeParse(item);
    if (parsed.success && parsed.data.type === "text" && parsed.data.text !== undefined) {
      parts.push(parsed.data.text);
    }
  }
  return parts.join("\n");
}

function registerExternalToolResultRef(
  rawOutput: string,
  ctx: ParseLineContext,
): OutputRefId | null {
  const match = TOOL_RESULT_FILE_MARKER.exec(rawOutput);
  const fileName = match?.[1];
  if (fileName === undefined || fileName.includes("..")) {
    return null;
  }
  const sessionDir = join(dirname(ctx.filePath), basename(ctx.filePath, ".jsonl"));
  const allowedRootDir = join(sessionDir, "tool-results");
  return ctx.registerOutput({
    kind: "claude_tool_result_file",
    sessionId: ctx.sessionId,
    filePath: join(allowedRootDir, fileName),
    allowedRootDir,
  });
}

function buildToolResultEffect(
  item: ClaudeContentItem,
  ctx: ParseLineContext,
): ParsedLineEffect | null {
  if (item.tool_use_id === undefined || item.tool_use_id.length === 0) {
    return null;
  }
  const outputText = extractTextFromClaudeContent(item.content);
  const externalRef = registerExternalToolResultRef(outputText, ctx);
  const truncated = truncateToolOutput(outputText, ctx, externalRef);
  return {
    kind: "update_tool",
    toolCallId: item.tool_use_id.slice(0, 128),
    status: item.is_error === true ? "failed" : "succeeded",
    outputPreview: truncated.preview.length > 0 ? truncated.preview : null,
    outputTruncated: truncated.truncated,
    outputTotalBytes: truncated.totalBytes,
    outputId: truncated.outputId,
  };
}

export function parseClaudeUserString(
  rawText: string,
  timestamp: string | null,
  ctx: ParseLineContext,
): readonly ParsedLineEffect[] {
  if (isLocalCommandWrapperBlock(rawText)) {
    return [{ kind: "ignore" }];
  }
  const cleaned = stripClaudeSystemReminders(rawText);
  if (cleaned.length === 0) {
    return [{ kind: "ignore" }];
  }
  const truncated = truncateConversationText(cleaned, ctx);
  const block = ConversationBlockSchema.parse({
    kind: "owner_message",
    id: makeBlockId("cl_u", ctx.byteOffset, 0),
    sessionId: ctx.sessionId,
    timestamp,
    text: truncated.preview,
    imageCount: 0,
    truncated: truncated.truncated,
    outputId: truncated.outputId,
  });
  return [{ kind: "append", block, rawOwnerText: cleaned }];
}

function collectUserContentItem(
  item: ClaudeContentItem,
  ctx: ParseLineContext,
  effects: ParsedLineEffect[],
  textParts: string[],
): number {
  if (item.type === "tool_result") {
    const eff = buildToolResultEffect(item, ctx);
    if (eff !== null) effects.push(eff);
    return 0;
  }
  if (item.type === "text" && item.text !== undefined) {
    if (!isLocalCommandWrapperBlock(item.text)) {
      const cleaned = stripClaudeSystemReminders(item.text);
      if (cleaned.length > 0) textParts.push(cleaned);
    }
    return 0;
  }
  return item.type === "image" ? 1 : 0;
}

export function parseClaudeUserArray(
  items: readonly unknown[],
  timestamp: string | null,
  ctx: ParseLineContext,
): readonly ParsedLineEffect[] {
  const effects: ParsedLineEffect[] = [];
  const textParts: string[] = [];
  let imageCount = 0;

  for (const rawItem of items) {
    const parsed = ClaudeContentItemSchema.safeParse(rawItem);
    if (!parsed.success) continue;
    imageCount += collectUserContentItem(parsed.data, ctx, effects, textParts);
  }

  const combinedText = textParts.join("\n").trim();
  if (combinedText.length > 0 || imageCount > 0) {
    const truncated = truncateConversationText(combinedText, ctx);
    const block = ConversationBlockSchema.parse({
      kind: "owner_message",
      id: makeBlockId("cl_u", ctx.byteOffset, effects.length),
      sessionId: ctx.sessionId,
      timestamp,
      text: truncated.preview,
      imageCount,
      truncated: truncated.truncated,
      outputId: truncated.outputId,
    });
    effects.push({ kind: "append", block, rawOwnerText: combinedText });
  }
  return effects.length > 0 ? effects : [{ kind: "ignore" }];
}

function buildToolUseEffect(
  item: ClaudeContentItem,
  timestamp: string | null,
  idx: number,
  ctx: ParseLineContext,
): ParsedLineEffect | null {
  if (item.id === undefined || item.name === undefined) {
    return null;
  }
  const inputObj = item.input ?? {};
  const inputJson = Object.keys(inputObj).length > 0 ? JSON.stringify(inputObj) : "";
  const inputTrunc = inputJson.length > 0 ? truncateToolInput(inputJson, ctx) : null;
  return {
    kind: "append",
    block: ConversationBlockSchema.parse({
      kind: "tool_call",
      id: makeBlockId("cl_tc", ctx.byteOffset, idx),
      sessionId: ctx.sessionId,
      timestamp,
      toolCallId: item.id.slice(0, 128),
      toolName: item.name.slice(0, 120),
      status: "running",
      summary: extractToolSummary(inputObj, ctx.homeDir),
      inputPreview: inputTrunc !== null ? inputTrunc.preview : null,
      inputTruncated: inputTrunc?.truncated ?? false,
      inputOutputId: inputTrunc?.outputId ?? null,
      fileDiff: extractFileEditDiff(item.name, inputObj, ctx),
      outputPreview: null,
      outputTruncated: false,
      outputTotalBytes: null,
      outputId: null,
    }),
  };
}

function buildAssistantItemEffect(
  item: ClaudeContentItem,
  isApiError: boolean,
  timestamp: string | null,
  idx: number,
  ctx: ParseLineContext,
): ParsedLineEffect | null {
  if (item.type === "thinking" && item.thinking !== undefined && item.thinking.length > 0) {
    const truncated = truncateConversationText(item.thinking, ctx);
    return {
      kind: "append",
      block: ConversationBlockSchema.parse({
        kind: "thinking",
        id: makeBlockId("cl_th", ctx.byteOffset, idx),
        sessionId: ctx.sessionId,
        timestamp,
        text: truncated.preview,
        truncated: truncated.truncated,
        outputId: truncated.outputId,
      }),
    };
  }
  if (item.type === "text" && item.text !== undefined && item.text.length > 0) {
    const truncated = truncateConversationText(item.text, ctx);
    return {
      kind: "append",
      block: ConversationBlockSchema.parse({
        kind: "assistant_reply",
        id: makeBlockId("cl_a", ctx.byteOffset, idx),
        sessionId: ctx.sessionId,
        timestamp,
        text: truncated.preview,
        isError: isApiError,
        truncated: truncated.truncated,
        outputId: truncated.outputId,
      }),
    };
  }
  if (item.type === "tool_use") {
    return buildToolUseEffect(item, timestamp, idx, ctx);
  }
  return null;
}

export function parseClaudeAssistantArray(
  items: readonly unknown[],
  isApiError: boolean,
  timestamp: string | null,
  ctx: ParseLineContext,
): readonly ParsedLineEffect[] {
  const effects: ParsedLineEffect[] = [];
  for (const rawItem of items) {
    const parsed = ClaudeContentItemSchema.safeParse(rawItem);
    if (!parsed.success) continue;
    const eff = buildAssistantItemEffect(
      parsed.data,
      isApiError,
      timestamp,
      effects.length,
      ctx,
    );
    if (eff !== null) {
      effects.push(eff);
    }
  }
  return effects.length > 0 ? effects : [{ kind: "ignore" }];
}
