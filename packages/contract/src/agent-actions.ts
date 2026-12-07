import { z } from "zod";
import { InitialMessageDeliveryStateSchema } from "./conversation-blocks.ts";
import { AgentIdSchema, IsoTimestampSchema } from "./identifiers.ts";
import {
  ImageAttachmentIdSchema,
  OutboundMessageIdSchema,
} from "./segment3-identifiers.ts";
import { AgentStatusSchema, type AgentStatus } from "./vocabulary.ts";

/**
 * Agent statuses where owner messages may be sent (ADR 0015 & decisions #47/#51):
 * - Allowed: `working`, `new_reply`, `idle`.
 * - Blocked: `waiting` (approval/answer/login handled in Segment 5), `error`
 *   (including crashed back to shell), and `unreported` (unknown whether waiting).
 */
export const SENDABLE_AGENT_STATUSES = [
  "working",
  "new_reply",
  "idle",
] as const satisfies readonly [AgentStatus, ...AgentStatus[]];

export const SendableAgentStatusSchema = z.enum(SENDABLE_AGENT_STATUSES);
export type SendableAgentStatus = z.infer<typeof SendableAgentStatusSchema>;

export const NON_SENDABLE_AGENT_STATUSES = [
  "waiting",
  "error",
  "unreported",
] as const satisfies readonly [AgentStatus, ...AgentStatus[]];

export const NonSendableAgentStatusSchema = z.enum(NON_SENDABLE_AGENT_STATUSES);
export type NonSendableAgentStatus = z.infer<
  typeof NonSendableAgentStatusSchema
>;

export const SEND_MESSAGE_STATUS_POLICY = {
  allowedStatuses: SENDABLE_AGENT_STATUSES,
  blockedStatuses: NON_SENDABLE_AGENT_STATUSES,
  requiresExpectedStatus: true,
  usesForceFlag: false,
  ownerOnly: true,
} as const;

export function isAgentStatusSendable(
  status: AgentStatus,
): status is SendableAgentStatus {
  return status === "working" || status === "new_reply" || status === "idle";
}

export const MAX_IMAGE_UPLOAD_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGES_PER_MESSAGE = 10;
export const MAX_MESSAGE_TEXT_LENGTH = 100_000;

export const ALLOWED_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;
export const AllowedImageMimeTypeSchema = z.enum(ALLOWED_IMAGE_MIME_TYPES);
export type AllowedImageMimeType = z.infer<typeof AllowedImageMimeTypeSchema>;

export const UploadAgentImageInputSchema = z.strictObject({
  agentId: AgentIdSchema,
  file: z
    .file()
    .min(1)
    .max(MAX_IMAGE_UPLOAD_BYTES)
    .mime([...ALLOWED_IMAGE_MIME_TYPES]),
});
export type UploadAgentImageInput = z.infer<typeof UploadAgentImageInputSchema>;

export const UploadAgentImageOutputSchema = z.strictObject({
  imageId: ImageAttachmentIdSchema,
  agentId: AgentIdSchema,
  mimeType: AllowedImageMimeTypeSchema,
  sizeBytes: z.number().int().min(1).max(MAX_IMAGE_UPLOAD_BYTES),
  expiresAt: IsoTimestampSchema,
});
export type UploadAgentImageOutput = z.infer<
  typeof UploadAgentImageOutputSchema
>;

export const SendAgentMessageInputSchema = z
  .strictObject({
    agentId: AgentIdSchema,
    expectedStatus: SendableAgentStatusSchema,
    text: z.string().max(MAX_MESSAGE_TEXT_LENGTH),
    imageIds: z
      .array(ImageAttachmentIdSchema)
      .max(MAX_IMAGES_PER_MESSAGE)
      .optional(),
  })
  .superRefine((input, ctx) => {
    const hasText = input.text.trim().length > 0;
    const images = input.imageIds ?? [];
    if (!hasText && images.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["text"],
        message: "message must include non-empty text or at least one imageId",
      });
    }
    const seen = new Set<string>();
    for (let i = 0; i < images.length; i += 1) {
      const id = images[i];
      if (id === undefined) continue;
      if (seen.has(id)) {
        ctx.addIssue({
          code: "custom",
          path: ["imageIds", i],
          message: "duplicate imageId in message attachments",
        });
      }
      seen.add(id);
    }
  });
export type SendAgentMessageInput = z.infer<typeof SendAgentMessageInputSchema>;

export const SendAgentMessageOutputSchema = z.strictObject({
  messageId: OutboundMessageIdSchema,
  agentId: AgentIdSchema,
  deliveryState: InitialMessageDeliveryStateSchema,
  sentAt: IsoTimestampSchema,
  imageCount: z.number().int().min(0).max(MAX_IMAGES_PER_MESSAGE),
});
export type SendAgentMessageOutput = z.infer<
  typeof SendAgentMessageOutputSchema
>;

export const INTERRUPT_OUTCOMES = [
  "interrupted",
  "already_idle",
  "timed_out",
] as const;
export const InterruptOutcomeSchema = z.enum(INTERRUPT_OUTCOMES);
export type InterruptOutcome = z.infer<typeof InterruptOutcomeSchema>;

export const InterruptAgentInputSchema = z.strictObject({
  agentId: AgentIdSchema,
  confirmed: z.literal(true),
});
export type InterruptAgentInput = z.infer<typeof InterruptAgentInputSchema>;

export const InterruptAgentOutputSchema = z.strictObject({
  agentId: AgentIdSchema,
  outcome: InterruptOutcomeSchema,
  status: AgentStatusSchema,
  interruptedAt: IsoTimestampSchema,
});
export type InterruptAgentOutput = z.infer<typeof InterruptAgentOutputSchema>;
