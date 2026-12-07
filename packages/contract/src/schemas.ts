import { z } from "zod";
import {
  AgentIdSchema,
  BearerTokenSchema,
  EventSeqSchema,
  GitHubProjectIdSchema,
  IsoTimestampSchema,
  LocalProjectIdSchema,
  MachineCodeSchema,
  OneTimeCodeSchema,
  ProjectIdSchema,
  TerminalIdSchema,
  WorkGroupIdSchema,
  extractLocalProjectMachineCode,
  isProjectCompatibleWithMachine,
  isScopedToMachine,
} from "./identifiers.ts";
import {
  AgentProviderSchema,
  AgentStatusSchema,
  NonWaitingAgentStatusSchema,
  RoleKindSchema,
  WaitingKindSchema,
} from "./vocabulary.ts";

const OwnerIdentitySchema = z.strictObject({
  kind: z.literal("owner"),
});

const RoleIdentitySchema = z
  .strictObject({
    kind: z.literal("role"),
    role: RoleKindSchema,
    machineCode: MachineCodeSchema,
    projectId: ProjectIdSchema,
    workGroupId: WorkGroupIdSchema,
    issueNumber: z.number().int().min(1),
  })
  .superRefine((identity, ctx) => {
    if (!isProjectCompatibleWithMachine(identity.projectId, identity.machineCode)) {
      ctx.addIssue({
        code: "custom",
        path: ["projectId"],
        message: "local projectId must match machineCode prefix",
      });
    }
    if (!isScopedToMachine(identity.workGroupId, identity.machineCode)) {
      ctx.addIssue({
        code: "custom",
        path: ["workGroupId"],
        message: "workGroupId must match machineCode prefix",
      });
    }
  });

const StandaloneAgentIdentitySchema = z
  .strictObject({
    kind: z.literal("standalone_agent"),
    machineCode: MachineCodeSchema,
    agentId: AgentIdSchema,
  })
  .superRefine((identity, ctx) => {
    if (!isScopedToMachine(identity.agentId, identity.machineCode)) {
      ctx.addIssue({
        code: "custom",
        path: ["agentId"],
        message: "agentId must match machineCode prefix",
      });
    }
  });

export const IdentitySchema = z.discriminatedUnion("kind", [
  OwnerIdentitySchema,
  RoleIdentitySchema,
  StandaloneAgentIdentitySchema,
]);
export type Identity = z.infer<typeof IdentitySchema>;

const AgentBaseFields = {
  id: AgentIdSchema,
  terminalId: TerminalIdSchema,
  machineCode: MachineCodeSchema,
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

const GitHubProjectSummarySchema = z.strictObject({
  kind: z.literal("github_repo"),
  id: GitHubProjectIdSchema,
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
  GitHubProjectSummarySchema,
  LocalProjectSummarySchema,
]);
export type ProjectSummary = z.infer<typeof ProjectSummarySchema>;

const GitHubProjectGroupSchema = z.strictObject({
  kind: z.literal("github_repo"),
  id: GitHubProjectIdSchema,
  machineCode: z.null(),
  name: z.string().min(1).max(200),
  agents: z.array(AgentSummarySchema),
});

const LocalProjectGroupSchema = z.strictObject({
  kind: z.literal("local"),
  id: LocalProjectIdSchema,
  machineCode: MachineCodeSchema,
  name: z.string().min(1).max(200),
  agents: z.array(AgentSummarySchema),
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
    GitHubProjectGroupSchema,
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

export const ExchangeCodeInputSchema = z.strictObject({
  code: OneTimeCodeSchema,
});
export type ExchangeCodeInput = z.infer<typeof ExchangeCodeInputSchema>;

export const ExchangeCodeOutputSchema = z.strictObject({
  token: BearerTokenSchema,
  tokenType: z.literal("Bearer"),
  identity: IdentitySchema,
  expiresAt: IsoTimestampSchema.nullable(),
});
export type ExchangeCodeOutput = z.infer<typeof ExchangeCodeOutputSchema>;
