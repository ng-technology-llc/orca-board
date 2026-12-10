import { basename, dirname, join } from "node:path";
import {
  ConversationBlockSchema,
  type OutputRefId,
} from "@orca-board/contract";
import { extractClaudeConversationOwnerFromContent } from "@orca-board/host-runtime";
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

function buildOwnerMessageEffect(params: {
  readonly text: string;
  readonly imageCount: number;
  readonly isSlashCommand: boolean;
  readonly timestamp: string | null;
  readonly idx: number;
  readonly ctx: ParseLineContext;
}): ParsedLineEffect {
  const truncated = truncateConversationText(params.text, params.ctx);
  const block = ConversationBlockSchema.parse({
    kind: "owner_message",
    id: makeBlockId("cl_u", params.ctx.byteOffset, params.idx),
    sessionId: params.ctx.sessionId,
    timestamp: params.timestamp,
    text: truncated.preview,
    imageCount: params.imageCount,
    truncated: truncated.truncated,
    outputId: truncated.outputId,
  });
  return {
    kind: "append",
    block,
    rawOwnerText: params.text,
    ...(params.isSlashCommand ? { isSlashCommand: true } : {}),
  };
}

export function parseClaudeUserString(
  rawText: string,
  timestamp: string | null,
  ctx: ParseLineContext,
): readonly ParsedLineEffect[] {
  const extracted = extractClaudeConversationOwnerFromContent(rawText);
  if (extracted === null) {
    return [{ kind: "ignore" }];
  }
  return [
    buildOwnerMessageEffect({
      text: extracted.text,
      imageCount: 0,
      isSlashCommand: extracted.isSlashCommand,
      timestamp,
      idx: 0,
      ctx,
    }),
  ];
}

function collectNonTextUserContentItem(
  item: ClaudeContentItem,
  ctx: ParseLineContext,
  effects: ParsedLineEffect[],
): number {
  if (item.type === "tool_result") {
    const eff = buildToolResultEffect(item, ctx);
    if (eff !== null) effects.push(eff);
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
  let imageCount = 0;

  for (const rawItem of items) {
    const parsed = ClaudeContentItemSchema.safeParse(rawItem);
    if (!parsed.success) continue;
    imageCount += collectNonTextUserContentItem(parsed.data, ctx, effects);
  }

  const extracted = extractClaudeConversationOwnerFromContent(items);
  const combinedText = extracted?.text ?? "";
  if (combinedText.length > 0 || imageCount > 0) {
    effects.push(
      buildOwnerMessageEffect({
        text: combinedText,
        imageCount,
        isSlashCommand: extracted?.isSlashCommand === true,
        timestamp,
        idx: effects.length,
        ctx,
      }),
    );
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
