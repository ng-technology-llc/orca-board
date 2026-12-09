import { z } from "zod";
import {
  AgentActivityEventSchema,
  AgentRemovedEventSchema,
  AgentUpsertedEventSchema,
  SnapshotEventSchema,
  type BoardEventApplyDecision,
} from "../agents/events.ts";
import {
  AgentIdSchema,
  IsoTimestampSchema,
  PositiveEventSeqSchema,
  ProjectIdSchema,
  WorkGroupIdSchema,
} from "../shared/identifiers.ts";
import {
  ALL_EVENT_KINDS,
  ConversationUpdatedEventSchema,
  TerminalRemovedEventSchema,
  TerminalUpsertedEventSchema,
  shouldApplySegment3BoardEvent,
} from "../terminals/terminal-events.ts";
import { ConversationSessionIdSchema } from "../shared/session-identifiers.ts";
import { HubAlertSchema } from "./hub-alerts.ts";
import { RoleQuestionSchema } from "../work-groups/role-communications.ts";
import { PanelReviewSummarySchema } from "../work-groups/panel-reviews.ts";
import { WorkGroupSummarySchema } from "../work-groups/work-groups.ts";

export const SEGMENT7_EVENT_KINDS = [
  "work_group_upserted",
  "hub_alert_upserted",
  "role_question_upserted",
  "panel_review_updated",
  "liaison_session_rotated",
] as const;

export const ALL_SEGMENT7_EVENT_KINDS = [
  ...ALL_EVENT_KINDS,
  ...SEGMENT7_EVENT_KINDS,
] as const;
export const AllSegment7EventKindSchema = z.enum(ALL_SEGMENT7_EVENT_KINDS);
export type AllSegment7EventKind = z.infer<typeof AllSegment7EventKindSchema>;

export const WorkGroupUpsertedEventSchema = z.strictObject({
  kind: z.literal("work_group_upserted"),
  seq: PositiveEventSeqSchema,
  serverTime: IsoTimestampSchema,
  workGroup: WorkGroupSummarySchema,
});
export type WorkGroupUpsertedEvent = z.infer<
  typeof WorkGroupUpsertedEventSchema
>;

export const HubAlertUpsertedEventSchema = z.strictObject({
  kind: z.literal("hub_alert_upserted"),
  seq: PositiveEventSeqSchema,
  serverTime: IsoTimestampSchema,
  alert: HubAlertSchema,
});
export type HubAlertUpsertedEvent = z.infer<typeof HubAlertUpsertedEventSchema>;

export const RoleQuestionUpsertedEventSchema = z.strictObject({
  kind: z.literal("role_question_upserted"),
  seq: PositiveEventSeqSchema,
  serverTime: IsoTimestampSchema,
  question: RoleQuestionSchema,
});
export type RoleQuestionUpsertedEvent = z.infer<
  typeof RoleQuestionUpsertedEventSchema
>;

export const PanelReviewUpdatedEventSchema = z.strictObject({
  kind: z.literal("panel_review_updated"),
  seq: PositiveEventSeqSchema,
  serverTime: IsoTimestampSchema,
  projectId: ProjectIdSchema,
  workGroupId: WorkGroupIdSchema,
  panelReview: PanelReviewSummarySchema,
});
export type PanelReviewUpdatedEvent = z.infer<
  typeof PanelReviewUpdatedEventSchema
>;

/**
 * Durable board event emitted when a project's liaison rotates to a fresh
 * conversation so the board inserts a divider and flushes buffered owner
 * messages (ADR 0020).
 */
export const LiaisonSessionRotatedEventSchema = z.strictObject({
  kind: z.literal("liaison_session_rotated"),
  seq: PositiveEventSeqSchema,
  serverTime: IsoTimestampSchema,
  projectId: ProjectIdSchema,
  agentId: AgentIdSchema,
  previousSessionId: ConversationSessionIdSchema.nullable(),
  nextSessionId: ConversationSessionIdSchema,
  reason: z.enum(["task_handed_off", "context_limit_approaching"]),
  bufferedOwnerMessageCount: z.number().int().nonnegative(),
});
export type LiaisonSessionRotatedEvent = z.infer<
  typeof LiaisonSessionRotatedEventSchema
>;

export const Segment7BoardEventSchema = z.discriminatedUnion("kind", [
  SnapshotEventSchema,
  AgentUpsertedEventSchema,
  AgentRemovedEventSchema,
  AgentActivityEventSchema,
  TerminalUpsertedEventSchema,
  TerminalRemovedEventSchema,
  ConversationUpdatedEventSchema,
  WorkGroupUpsertedEventSchema,
  HubAlertUpsertedEventSchema,
  RoleQuestionUpsertedEventSchema,
  PanelReviewUpdatedEventSchema,
  LiaisonSessionRotatedEventSchema,
]);
export type Segment7BoardEvent = z.infer<typeof Segment7BoardEventSchema>;

export function shouldApplySegment7BoardEvent(
  event: Segment7BoardEvent,
  lastAppliedDurableSeq: number | null,
): BoardEventApplyDecision {
  if (
    event.kind === "snapshot" ||
    event.kind === "agent_upserted" ||
    event.kind === "agent_removed" ||
    event.kind === "agent_activity" ||
    event.kind === "terminal_upserted" ||
    event.kind === "terminal_removed" ||
    event.kind === "conversation_updated"
  ) {
    return shouldApplySegment3BoardEvent(event, lastAppliedDurableSeq);
  }
  if (lastAppliedDurableSeq === null) {
    return { apply: false, nextDurableSeq: null, resync: true };
  }
  if (event.seq <= lastAppliedDurableSeq) {
    return { apply: false, nextDurableSeq: lastAppliedDurableSeq, resync: false };
  }
  if (event.seq > lastAppliedDurableSeq + 1) {
    return { apply: false, nextDurableSeq: lastAppliedDurableSeq, resync: true };
  }
  return { apply: true, nextDurableSeq: event.seq, resync: false };
}
