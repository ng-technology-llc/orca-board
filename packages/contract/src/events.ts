import { z } from "zod";
import {
  AgentIdSchema,
  EventSeqSchema,
  IsoTimestampSchema,
  PositiveEventSeqSchema,
  ProjectIdSchema,
} from "./identifiers.ts";
import {
  AgentSummarySchema,
  ProjectGroupSchema,
  ProjectSummarySchema,
  checkUniqueProjects,
} from "./schemas.ts";
import { SnapshotReasonSchema } from "./vocabulary.ts";

export const SubscribeEventsInputSchema = z.strictObject({
  afterSeq: EventSeqSchema.optional(),
});
export type SubscribeEventsInput = z.infer<typeof SubscribeEventsInputSchema>;

export const SnapshotEventSchema = z
  .strictObject({
    kind: z.literal("snapshot"),
    seq: EventSeqSchema,
    serverTime: IsoTimestampSchema,
    reason: SnapshotReasonSchema,
    projects: z.array(ProjectGroupSchema),
  })
  .superRefine((event, ctx) => {
    checkUniqueProjects(event.projects, ctx);
  });
export type SnapshotEvent = z.infer<typeof SnapshotEventSchema>;

export const AgentUpsertedEventSchema = z
  .strictObject({
    kind: z.literal("agent_upserted"),
    seq: PositiveEventSeqSchema,
    serverTime: IsoTimestampSchema,
    project: ProjectSummarySchema,
    agent: AgentSummarySchema,
  })
  .superRefine((event, ctx) => {
    if (event.agent.projectId !== event.project.id) {
      ctx.addIssue({
        code: "custom",
        path: ["agent", "projectId"],
        message: "agent projectId must match event project id",
      });
    }
  });
export type AgentUpsertedEvent = z.infer<typeof AgentUpsertedEventSchema>;

export const AgentRemovedEventSchema = z.strictObject({
  kind: z.literal("agent_removed"),
  seq: PositiveEventSeqSchema,
  serverTime: IsoTimestampSchema,
  agentId: AgentIdSchema,
  projectId: ProjectIdSchema,
});
export type AgentRemovedEvent = z.infer<typeof AgentRemovedEventSchema>;

export const AgentActivityEventSchema = z.strictObject({
  kind: z.literal("agent_activity"),
  seq: EventSeqSchema,
  serverTime: IsoTimestampSchema,
  agentId: AgentIdSchema,
  activity: z.string().min(1).max(500).nullable(),
});
export type AgentActivityEvent = z.infer<typeof AgentActivityEventSchema>;

export const BoardEventSchema = z.discriminatedUnion("kind", [
  SnapshotEventSchema,
  AgentUpsertedEventSchema,
  AgentRemovedEventSchema,
  AgentActivityEventSchema,
]);
export type BoardEvent = z.infer<typeof BoardEventSchema>;
