import { z } from "zod";
import {
  AgentIdSchema,
  EventSeqSchema,
  IsoTimestampSchema,
  PositiveEventSeqSchema,
  ProjectIdSchema,
  extractMachineCode,
  isProjectCompatibleWithMachine,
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
    if (
      event.project.kind === "local" &&
      event.agent.machineCode !== event.project.machineCode
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["agent", "machineCode"],
        message: "agent in local project must match project machineCode",
      });
    }
  });
export type AgentUpsertedEvent = z.infer<typeof AgentUpsertedEventSchema>;

export const AgentRemovedEventSchema = z
  .strictObject({
    kind: z.literal("agent_removed"),
    seq: PositiveEventSeqSchema,
    serverTime: IsoTimestampSchema,
    agentId: AgentIdSchema,
    projectId: ProjectIdSchema,
  })
  .superRefine((event, ctx) => {
    const agentMachine = extractMachineCode(event.agentId);
    if (!isProjectCompatibleWithMachine(event.projectId, agentMachine)) {
      ctx.addIssue({
        code: "custom",
        path: ["projectId"],
        message: "local projectId must match removed agent machineCode",
      });
    }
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
