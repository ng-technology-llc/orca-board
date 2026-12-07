import { z } from "zod";
import {
  AgentActivityEventSchema,
  AgentRemovedEventSchema,
  AgentUpsertedEventSchema,
  SnapshotEventSchema,
  type BoardEventApplyDecision,
} from "./events.ts";
import { EventSeqSchema, IsoTimestampSchema } from "./identifiers.ts";
import {
  ConversationUpdatedEventSchema,
  TerminalRemovedEventSchema,
  TerminalUpsertedEventSchema,
  applyEphemeralEventSeq,
} from "./segment3-events.ts";
import {
  ALL_SEGMENT5_EVENT_KINDS,
  QuestionsChangedEventSchema,
  shouldApplySegment5BoardEvent,
} from "./segment5-events.ts";
import { IsolationStateSchema } from "./isolation-status.ts";
import { FrontGateBlockIdSchema } from "./segment6-identifiers.ts";

export const SEGMENT6_EVENT_KINDS = [
  "front_gate_changed",
  "isolation_status_changed",
] as const;

export const ALL_SEGMENT6_EVENT_KINDS = [
  ...ALL_SEGMENT5_EVENT_KINDS,
  ...SEGMENT6_EVENT_KINDS,
] as const;
export const AllSegment6EventKindSchema = z.enum(ALL_SEGMENT6_EVENT_KINDS);
export type AllSegment6EventKind = z.infer<typeof AllSegment6EventKindSchema>;

/**
 * Ephemeral summary hint emitted on the shared board SSE stream whenever the
 * front-gate blocked queue changes. Carries metadata counts/IDs only, never
 * outbound payloads or matched text.
 */
export const FrontGateChangedEventSchema = z.strictObject({
  kind: z.literal("front_gate_changed"),
  seq: EventSeqSchema,
  serverTime: IsoTimestampSchema,
  pendingCount: z.number().int().nonnegative(),
  changeKind: z.enum(["blocked", "approved", "consumed"]),
  blockId: FrontGateBlockIdSchema.nullable(),
});
export type FrontGateChangedEvent = z.infer<typeof FrontGateChangedEventSchema>;

/**
 * Ephemeral summary hint emitted on the shared board SSE stream whenever the
 * AI account isolation status changes (ADR 0018). Contains overall state only.
 */
export const IsolationStatusChangedEventSchema = z.strictObject({
  kind: z.literal("isolation_status_changed"),
  seq: EventSeqSchema,
  serverTime: IsoTimestampSchema,
  overallState: IsolationStateSchema,
});
export type IsolationStatusChangedEvent = z.infer<
  typeof IsolationStatusChangedEventSchema
>;

export const Segment6BoardEventSchema = z.discriminatedUnion("kind", [
  SnapshotEventSchema,
  AgentUpsertedEventSchema,
  AgentRemovedEventSchema,
  AgentActivityEventSchema,
  TerminalUpsertedEventSchema,
  TerminalRemovedEventSchema,
  ConversationUpdatedEventSchema,
  QuestionsChangedEventSchema,
  FrontGateChangedEventSchema,
  IsolationStatusChangedEventSchema,
]);
export type Segment6BoardEvent = z.infer<typeof Segment6BoardEventSchema>;

export function shouldApplySegment6BoardEvent(
  event: Segment6BoardEvent,
  lastAppliedDurableSeq: number | null,
): BoardEventApplyDecision {
  if (
    event.kind !== "front_gate_changed" &&
    event.kind !== "isolation_status_changed"
  ) {
    return shouldApplySegment5BoardEvent(event, lastAppliedDurableSeq);
  }
  if (lastAppliedDurableSeq === null) {
    return { apply: false, nextDurableSeq: null, resync: true };
  }
  return applyEphemeralEventSeq(event.seq, lastAppliedDurableSeq);
}
