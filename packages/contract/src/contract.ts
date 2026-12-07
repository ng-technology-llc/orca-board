import {
  eventIterator,
  type InferContractRouterInputs,
  type InferContractRouterOutputs,
} from "@orpc/contract";
import {
  AGENT_NOT_FOUND_ERROR,
  INVALID_ONE_TIME_CODE_ERROR,
} from "./errors.ts";
import {
  AgentActivityEventSchema,
  AgentRemovedEventSchema,
  AgentUpsertedEventSchema,
  BoardEventSchema,
  SnapshotEventSchema,
  SubscribeEventsInputSchema,
} from "./events.ts";
import { defineProcedure } from "./procedure.ts";
import {
  AgentSummarySchema,
  ExchangeCodeInputSchema,
  ExchangeCodeOutputSchema,
  IdentitySchema,
  ListAgentsOutputSchema,
  MarkAgentReadInputSchema,
  MarkAgentReadOutputSchema,
  ProjectGroupSchema,
  ProjectSummarySchema,
} from "./schemas.ts";
import { computeContractVersion } from "./version.ts";

export const listAgentsProcedure = defineProcedure({
  method: "GET",
  path: "/agents",
  summary: "List all agents grouped by project",
  description:
    "Returns all active or recently errored agents managed by herdr-core, grouped by project, together with serverTime and latestSeq.",
  tags: ["agents"],
  access: {
    auth: "bearer",
    allowedIdentities: ["owner", "role", "standalone_agent"],
  },
}).output(ListAgentsOutputSchema);

export const markAgentReadProcedure = defineProcedure({
  method: "POST",
  path: "/agents/{agentId}/read",
  summary: "Mark an agent reply as read",
  description:
    "Records that the owner has seen the agent's latest reply (or up to a specific turnSeq), transitioning new_reply to idle when no newer reply exists.",
  tags: ["agents"],
  access: {
    auth: "bearer",
    allowedIdentities: ["owner"],
  },
})
  .errors(AGENT_NOT_FOUND_ERROR)
  .input(MarkAgentReadInputSchema)
  .output(MarkAgentReadOutputSchema);

export const subscribeEventsProcedure = defineProcedure({
  method: "GET",
  path: "/events",
  summary: "Subscribe to board events over SSE",
  description:
    "Streams sequenced board events via Server-Sent Events. Pass afterSeq to resume from a sequence cursor within the server retention window; otherwise receives a snapshot first.",
  tags: ["events"],
  access: {
    auth: "bearer",
    allowedIdentities: ["owner"],
  },
})
  .input(SubscribeEventsInputSchema)
  .output(eventIterator(BoardEventSchema));

export const exchangeCodeProcedure = defineProcedure({
  method: "POST",
  path: "/auth/exchange",
  summary: "Exchange a one-time code for a bearer credential",
  description:
    "Consumes a short-lived one-time code produced by orca open and returns a bearer token bound to the corresponding identity.",
  tags: ["auth"],
  access: {
    auth: "one_time_code",
  },
})
  .errors(INVALID_ONE_TIME_CODE_ERROR)
  .input(ExchangeCodeInputSchema)
  .output(ExchangeCodeOutputSchema);

export const contract = {
  agents: {
    list: listAgentsProcedure,
    markRead: markAgentReadProcedure,
  },
  events: {
    subscribe: subscribeEventsProcedure,
  },
  auth: {
    exchangeCode: exchangeCodeProcedure,
  },
} as const;

export type Contract = typeof contract;
export type ContractInputs = InferContractRouterInputs<Contract>;
export type ContractOutputs = InferContractRouterOutputs<Contract>;

export const CONTRACT_VERSION = computeContractVersion(contract);

export const CONTRACT_COMMON_SCHEMAS = {
  Identity: { schema: IdentitySchema },
  AgentSummary: { schema: AgentSummarySchema },
  ProjectSummary: { schema: ProjectSummarySchema },
  ProjectGroup: { schema: ProjectGroupSchema },
  ListAgentsOutput: { schema: ListAgentsOutputSchema },
  SubscribeEventsInput: { schema: SubscribeEventsInputSchema },
  SnapshotEvent: { schema: SnapshotEventSchema },
  AgentUpsertedEvent: { schema: AgentUpsertedEventSchema },
  AgentRemovedEvent: { schema: AgentRemovedEventSchema },
  AgentActivityEvent: { schema: AgentActivityEventSchema },
  BoardEvent: { schema: BoardEventSchema },
  MarkAgentReadInput: { schema: MarkAgentReadInputSchema },
  MarkAgentReadOutput: { schema: MarkAgentReadOutputSchema },
  ExchangeCodeInput: { schema: ExchangeCodeInputSchema },
  ExchangeCodeOutput: { schema: ExchangeCodeOutputSchema },
} as const;
