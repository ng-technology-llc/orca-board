import { z } from "zod";

const SAFE_OPAQUE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const CONVERSATION_CURSOR_PATTERN = /^[A-Za-z0-9_-]{1,256}$/u;
const IMAGE_ATTACHMENT_ID_PATTERN = /^img:[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/u;
const OUTBOUND_MESSAGE_ID_PATTERN = /^msg:[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/u;

function createOpaqueRefSchema(kind: string): z.ZodString {
  return z
    .string()
    .min(1)
    .max(128)
    .regex(
      SAFE_OPAQUE_ID_PATTERN,
      `${kind} must be a safe opaque identifier without path separators or control characters`,
    )
    .refine(
      (value) => !value.includes(".."),
      `${kind} must not contain path traversal sequences`,
    );
}

/**
 * Opaque conversation session identifier recorded per terminal in chronological order
 * (e.g. provider session UUID, never a raw filesystem path).
 */
export const ConversationSessionIdSchema = createOpaqueRefSchema("sessionId");
export type ConversationSessionId = z.infer<typeof ConversationSessionIdSchema>;

/**
 * Stable opaque identifier for a normalized conversation block within a session.
 */
export const ConversationBlockIdSchema = createOpaqueRefSchema("blockId");
export type ConversationBlockId = z.infer<typeof ConversationBlockIdSchema>;

/**
 * Opaque URL-safe pagination cursor for scrolling backward through older
 * conversation blocks or chunked large outputs.
 */
export const ConversationCursorSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(
    CONVERSATION_CURSOR_PATTERN,
    "cursor must be a non-empty URL-safe opaque token",
  );
export type ConversationCursor = z.infer<typeof ConversationCursorSchema>;

/**
 * Opaque reference to a truncated large tool output or thinking block
 * fetched on demand without exposing host file paths or line offsets.
 */
export const OutputRefIdSchema = createOpaqueRefSchema("outputId");
export type OutputRefId = z.infer<typeof OutputRefIdSchema>;

/**
 * Opaque identifier for an uploaded image staged on the target machine
 * (e.g. `img:0194b8c2a1f04e7b`), never a filesystem path.
 */
export const ImageAttachmentIdSchema = z
  .string()
  .min(12)
  .max(68)
  .regex(
    IMAGE_ATTACHMENT_ID_PATTERN,
    "imageId must be an opaque img:<id> identifier",
  );
export type ImageAttachmentId = z.infer<typeof ImageAttachmentIdSchema>;

/**
 * Opaque identifier for a message dispatched to an agent terminal, used to
 * correlate delivery transitions (`queued` / `delivered` -> `read`).
 */
export const OutboundMessageIdSchema = z
  .string()
  .min(12)
  .max(68)
  .regex(
    OUTBOUND_MESSAGE_ID_PATTERN,
    "messageId must be an opaque msg:<id> identifier",
  );
export type OutboundMessageId = z.infer<typeof OutboundMessageIdSchema>;
