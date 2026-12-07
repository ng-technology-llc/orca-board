import { z } from "zod";
import {
  AgentIdSchema,
  BearerTokenSchema,
  EventSeqSchema,
  IsoTimestampSchema,
  LocalProjectIdSchema,
  MachineCodeSchema,
  OneTimeCodeSchema,
  ProjectIdSchema,
  RemoteRepoProjectIdSchema,
  TerminalIdSchema,
  extractLocalProjectMachineCode,
  isProjectCompatibleWithMachine,
  isScopedToMachine,
} from "./identifiers.ts";
import { OwnerIdentitySchema } from "./identity.ts";
import {
  AgentProviderSchema,
  AgentStatusSchema,
  NonWaitingAgentStatusSchema,
  WaitingKindSchema,
} from "./vocabulary.ts";

const AgentBaseFields = {
  id: AgentIdSchema,
  terminalId: TerminalIdSchema,
  machineCode: MachineCodeSchema,
  /**
   * Owner-only display label for the machine (e.g. hc machine name on the board).
   * Never embedded in IDs and always null for restricted non-owner callers.
   */
  machineLabel: z.string().min(1).max(120).nullable(),
  projectId: ProjectIdSchema,
  name: z.string().min(1).max(120),
  provider: AgentProviderSchema,
  statusSince: IsoTimestampSchema,
  activity: z.string().min(1).max(500).nullable(),
  turnSeq: z.number().int().nonnegative(),
} as const;

const WaitingAgentSummarySchema = z.strictObject({
  ...AgentBaseFields,
  status: z.literal("waiting"),
  waitingKind: WaitingKindSchema,
});

const NonWaitingAgentSummarySchema = z.strictObject({
  ...AgentBaseFields,
  status: NonWaitingAgentStatusSchema,
  waitingKind: z.null(),
});

function checkAgentMachineConsistency(
  agent: {
    readonly id: string;
    readonly terminalId: string;
    readonly projectId: string;
    readonly machineCode: string;
  },
  ctx: z.RefinementCtx,
): void {
  if (!isScopedToMachine(agent.id, agent.machineCode)) {
    ctx.addIssue({
      code: "custom",
      path: ["id"],
      message: "agent id must match machineCode prefix",
    });
  }
  if (!isScopedToMachine(agent.terminalId, agent.machineCode)) {
    ctx.addIssue({
      code: "custom",
      path: ["terminalId"],
      message: "terminalId must match machineCode prefix",
    });
  }
  if (!isProjectCompatibleWithMachine(agent.projectId, agent.machineCode)) {
    ctx.addIssue({
      code: "custom",
      path: ["projectId"],
      message: "local projectId must match agent machineCode",
    });
  }
}

export const AgentSummarySchema = z
  .discriminatedUnion("status", [
    WaitingAgentSummarySchema,
    NonWaitingAgentSummarySchema,
  ])
  .superRefine(checkAgentMachineConsistency);
export type AgentSummary = z.infer<typeof AgentSummarySchema>;

const RemoteRepoProjectSummarySchema = z.strictObject({
  kind: z.literal("remote_repo"),
  id: RemoteRepoProjectIdSchema,
  machineCode: z.null(),
  name: z.string().min(1).max(200),
});

const LocalProjectSummarySchema = z
  .strictObject({
    kind: z.literal("local"),
    id: LocalProjectIdSchema,
    machineCode: MachineCodeSchema,
    name: z.string().min(1).max(200),
  })
  .superRefine((project, ctx) => {
    if (extractLocalProjectMachineCode(project.id) !== project.machineCode) {
      ctx.addIssue({
        code: "custom",
        path: ["id"],
        message: "local project id must match machineCode",
      });
    }
  });

export const ProjectSummarySchema = z.discriminatedUnion("kind", [
  RemoteRepoProjectSummarySchema,
  LocalProjectSummarySchema,
]);
export type ProjectSummary = z.infer<typeof ProjectSummarySchema>;

const RemoteRepoProjectGroupSchema = z.strictObject({
  kind: z.literal("remote_repo"),
  id: RemoteRepoProjectIdSchema,
  machineCode: z.null(),
  name: z.string().min(1).max(200),
  agents: z.array(AgentSummarySchema).min(1),
});

const LocalProjectGroupSchema = z.strictObject({
  kind: z.literal("local"),
  id: LocalProjectIdSchema,
  machineCode: MachineCodeSchema,
  name: z.string().min(1).max(200),
  agents: z.array(AgentSummarySchema).min(1),
});

function checkProjectGroupAgents(
  groupId: string,
  requiredMachineCode: string | null,
  agents: readonly AgentSummary[],
  ctx: z.RefinementCtx,
): void {
  const seenIds = new Set<string>();
  for (let i = 0; i < agents.length; i += 1) {
    const agent = agents[i];
    if (agent === undefined) {
      continue;
    }
    if (agent.projectId !== groupId) {
      ctx.addIssue({
        code: "custom",
        path: ["agents", i, "projectId"],
        message: "agent projectId must match enclosing project id",
      });
    }
    if (
      requiredMachineCode !== null &&
      agent.machineCode !== requiredMachineCode
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["agents", i, "machineCode"],
        message: "agent in local project must match project machineCode",
      });
    }
    if (seenIds.has(agent.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["agents", i, "id"],
        message: "duplicate agent id within project group",
      });
    }
    seenIds.add(agent.id);
  }
}

export const ProjectGroupSchema = z
  .discriminatedUnion("kind", [
    RemoteRepoProjectGroupSchema,
    LocalProjectGroupSchema,
  ])
  .superRefine((group, ctx) => {
    if (
      group.kind === "local" &&
      extractLocalProjectMachineCode(group.id) !== group.machineCode
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["id"],
        message: "local project id must match machineCode",
      });
    }
    checkProjectGroupAgents(
      group.id,
      group.kind === "local" ? group.machineCode : null,
      group.agents,
      ctx,
    );
  });
export type ProjectGroup = z.infer<typeof ProjectGroupSchema>;

export function checkUniqueProjects(
  projects: readonly ProjectGroup[],
  ctx: z.RefinementCtx,
): void {
  const seenProjectIds = new Set<string>();
  for (let i = 0; i < projects.length; i += 1) {
    const project = projects[i];
    if (project === undefined) {
      continue;
    }
    if (seenProjectIds.has(project.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["projects", i, "id"],
        message: "duplicate project id in list",
      });
    }
    seenProjectIds.add(project.id);
  }
}

export const ListAgentsOutputSchema = z
  .strictObject({
    serverTime: IsoTimestampSchema,
    latestSeq: EventSeqSchema,
    projects: z.array(ProjectGroupSchema),
  })
  .superRefine((output, ctx) => {
    checkUniqueProjects(output.projects, ctx);
  });
export type ListAgentsOutput = z.infer<typeof ListAgentsOutputSchema>;

export const MarkAgentReadInputSchema = z.strictObject({
  agentId: AgentIdSchema,
  upToTurn: z.number().int().min(1).optional(),
});
export type MarkAgentReadInput = z.infer<typeof MarkAgentReadInputSchema>;

export const MarkAgentReadOutputSchema = z.strictObject({
  agentId: AgentIdSchema,
  readUpToTurn: z.number().int().nonnegative(),
  status: AgentStatusSchema,
  changed: z.boolean(),
});
export type MarkAgentReadOutput = z.infer<typeof MarkAgentReadOutputSchema>;

export const CreateOneTimeCodeOutputSchema = z.strictObject({
  code: OneTimeCodeSchema,
  expiresAt: IsoTimestampSchema,
  ttlSeconds: z.number().int().min(1).max(300),
});
export type CreateOneTimeCodeOutput = z.infer<
  typeof CreateOneTimeCodeOutputSchema
>;

export const ExchangeCodeInputSchema = z.strictObject({
  code: OneTimeCodeSchema,
});
export type ExchangeCodeInput = z.infer<typeof ExchangeCodeInputSchema>;

export const ExchangeCodeOutputSchema = z.strictObject({
  token: BearerTokenSchema,
  tokenType: z.literal("Bearer"),
  identity: OwnerIdentitySchema,
  expiresAt: IsoTimestampSchema.nullable(),
});
export type ExchangeCodeOutput = z.infer<typeof ExchangeCodeOutputSchema>;
