import { z } from "zod";
import { IsoTimestampSchema } from "./identifiers.ts";
import {
  ConversationBlockIdSchema,
  ConversationSessionIdSchema,
  OutboundMessageIdSchema,
  OutputRefIdSchema,
} from "./segment3-identifiers.ts";

export const INITIAL_MESSAGE_DELIVERY_STATES = ["queued", "delivered"] as const;
export const InitialMessageDeliveryStateSchema = z.enum(
  INITIAL_MESSAGE_DELIVERY_STATES,
);
export type InitialMessageDeliveryState = z.infer<
  typeof InitialMessageDeliveryStateSchema
>;

export const MESSAGE_DELIVERY_STATES = [
  ...INITIAL_MESSAGE_DELIVERY_STATES,
  "read",
] as const;
export const MessageDeliveryStateSchema = z.enum(MESSAGE_DELIVERY_STATES);
export type MessageDeliveryState = z.infer<typeof MessageDeliveryStateSchema>;

export const CONVERSATION_BLOCK_KINDS = [
  "owner_message",
  "assistant_reply",
  "thinking",
  "tool_call",
  "divider",
  "unreadable",
] as const;
export const ConversationBlockKindSchema = z.enum(CONVERSATION_BLOCK_KINDS);
export type ConversationBlockKind = z.infer<typeof ConversationBlockKindSchema>;

export const TOOL_CALL_STATUSES = ["running", "succeeded", "failed"] as const;
export const ToolCallStatusSchema = z.enum(TOOL_CALL_STATUSES);
export type ToolCallStatus = z.infer<typeof ToolCallStatusSchema>;

export const DIVIDER_REASONS = ["compacted", "session_switched"] as const;
export const DividerReasonSchema = z.enum(DIVIDER_REASONS);
export type DividerReason = z.infer<typeof DividerReasonSchema>;

/**
 * Before/after file edit diff extracted only for common file-editing tools
 * whose parameters carry both old and new content (ADR 0015). Paths are
 * normalized with home directories scrubbed.
 */
export const FileEditDiffSchema = z.strictObject({
  path: z.string().min(1).max(500),
  before: z.string(),
  after: z.string(),
  truncated: z.boolean(),
});
export type FileEditDiff = z.infer<typeof FileEditDiffSchema>;

const ConversationBlockBaseFields = {
  id: ConversationBlockIdSchema,
  sessionId: ConversationSessionIdSchema,
  timestamp: IsoTimestampSchema.nullable(),
} as const;

export const OwnerMessageBlockSchema = z.strictObject({
  ...ConversationBlockBaseFields,
  kind: z.literal("owner_message"),
  text: z.string(),
  imageCount: z.number().int().nonnegative(),
  deliveryState: MessageDeliveryStateSchema.optional(),
  outboundMessageId: OutboundMessageIdSchema.optional(),
});
export type OwnerMessageBlock = z.infer<typeof OwnerMessageBlockSchema>;

export const AssistantReplyBlockSchema = z.strictObject({
  ...ConversationBlockBaseFields,
  kind: z.literal("assistant_reply"),
  text: z.string(),
  isError: z.boolean(),
});
export type AssistantReplyBlock = z.infer<typeof AssistantReplyBlockSchema>;

function checkTruncatedOutputRef(
  truncated: boolean,
  outputId: string | null,
  ctx: z.RefinementCtx,
): void {
  if (truncated && outputId === null) {
    ctx.addIssue({
      code: "custom",
      path: ["outputId"],
      message: "outputId is required when output is truncated",
    });
  }
  if (!truncated && outputId !== null) {
    ctx.addIssue({
      code: "custom",
      path: ["outputId"],
      message: "outputId must be null when output is not truncated",
    });
  }
}

export const ThinkingBlockSchema = z
  .strictObject({
    ...ConversationBlockBaseFields,
    kind: z.literal("thinking"),
    text: z.string(),
    truncated: z.boolean(),
    outputId: OutputRefIdSchema.nullable(),
  })
  .superRefine((block, ctx) => {
    checkTruncatedOutputRef(block.truncated, block.outputId, ctx);
  });
export type ThinkingBlock = z.infer<typeof ThinkingBlockSchema>;

export const ToolCallBlockSchema = z
  .strictObject({
    ...ConversationBlockBaseFields,
    kind: z.literal("tool_call"),
    toolCallId: z.string().min(1).max(128),
    toolName: z.string().min(1).max(120),
    status: ToolCallStatusSchema,
    summary: z.string().min(1).max(500).nullable(),
    inputPreview: z.string().max(4000).nullable(),
    fileDiff: FileEditDiffSchema.nullable(),
    outputPreview: z.string().nullable(),
    outputTruncated: z.boolean(),
    outputTotalBytes: z.number().int().nonnegative().nullable(),
    outputId: OutputRefIdSchema.nullable(),
  })
  .superRefine((block, ctx) => {
    checkTruncatedOutputRef(block.outputTruncated, block.outputId, ctx);
  });
export type ToolCallBlock = z.infer<typeof ToolCallBlockSchema>;

export const DividerBlockSchema = z
  .strictObject({
    ...ConversationBlockBaseFields,
    kind: z.literal("divider"),
    reason: DividerReasonSchema,
    summary: z.string().max(4000).nullable(),
    previousSessionId: ConversationSessionIdSchema.nullable(),
  })
  .superRefine((block, ctx) => {
    if (block.reason === "compacted" && block.previousSessionId !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["previousSessionId"],
        message: "previousSessionId must be null for compacted dividers",
      });
    }
  });
export type DividerBlock = z.infer<typeof DividerBlockSchema>;

export const UnreadableBlockSchema = z.strictObject({
  ...ConversationBlockBaseFields,
  kind: z.literal("unreadable"),
  count: z.number().int().min(1),
});
export type UnreadableBlock = z.infer<typeof UnreadableBlockSchema>;

/**
 * Whitelisted normalized conversation block (ADR 0015). Strict object schemas
 * guarantee that raw provider records, env vars, account metadata, and system
 * instruction payloads are never forwarded to clients.
 */
export const ConversationBlockSchema = z.discriminatedUnion("kind", [
  OwnerMessageBlockSchema,
  AssistantReplyBlockSchema,
  ThinkingBlockSchema,
  ToolCallBlockSchema,
  DividerBlockSchema,
  UnreadableBlockSchema,
]);
export type ConversationBlock = z.infer<typeof ConversationBlockSchema>;
