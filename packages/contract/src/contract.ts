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
import { IdentitySchema, OwnerIdentitySchema } from "./identity.ts";
import { defineProcedure } from "./procedure.ts";
import {
  AgentSummarySchema,
  CreateOneTimeCodeOutputSchema,
  ExchangeCodeInputSchema,
  ExchangeCodeOutputSchema,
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
    "Returns active or recently errored agents managed by herdr-core grouped by non-empty projects (remote_repo projects merge same normalized origin across machines; local projects are separated by machine and hashed path). Results are scoped by caller identity: owner sees all projects, machineLabel, and activity; role sees only its bound projectId with machineLabel=null; standalone_agent sees only its own agentId with machineLabel=null.",
  tags: ["agents"],
  access: {
    auth: "bearer",
    allowedIdentities: ["owner", "role", "standalone_agent"],
  },
  cli: { exposeToAiCli: true },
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
  cli: { exposeToAiCli: false },
})
  .errors(AGENT_NOT_FOUND_ERROR)
  .input(MarkAgentReadInputSchema)
  .output(MarkAgentReadOutputSchema);

export const subscribeEventsProcedure = defineProcedure({
  method: "GET",
  path: "/events",
  summary: "Subscribe to board events over SSE",
  description:
    "Streams sequenced board events via Server-Sent Events. Without afterSeq, emits snapshot(reason=initial) first. When afterSeq is before the retention window, greater than server latestSeq, or sent while latestSeq=0, emits snapshot(reason=resync) first instead of failing. Otherwise replays durable events (seq > afterSeq) and emits current in-memory agent_activity frames so in-window reconnects sync live activity. agent_activity does not advance durable seq; clients must apply it when event.seq === lastAppliedDurableSeq and only drop it when event.seq < lastAppliedDurableSeq.",
  tags: ["events"],
  access: {
    auth: "bearer",
    allowedIdentities: ["owner"],
  },
  cli: { exposeToAiCli: false },
})
  .input(SubscribeEventsInputSchema)
  .output(eventIterator(BoardEventSchema));

export const createOneTimeCodeProcedure = defineProcedure({
  method: "POST",
  path: "/auth/one-time-code",
  summary: "Issue a short-lived one-time code for opening the board",
  description:
    "Owner-only endpoint called by orca open to mint a short-lived one-time code (e.g. 60s TTL) that the browser exchanges for an owner bearer credential via POST /auth/exchange.",
  tags: ["auth"],
  access: {
    auth: "bearer",
    allowedIdentities: ["owner"],
  },
  cli: { exposeToAiCli: false },
}).output(CreateOneTimeCodeOutputSchema);

export const exchangeCodeProcedure = defineProcedure({
  method: "POST",
  path: "/auth/exchange",
  summary: "Exchange a one-time code for an owner bearer credential",
  description:
    "Consumes a short-lived one-time code issued by POST /auth/one-time-code and returns a bearer token bound strictly to the owner identity.",
  tags: ["auth"],
  access: {
    auth: "one_time_code",
  },
  cli: { exposeToAiCli: false },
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
    createOneTimeCode: createOneTimeCodeProcedure,
    exchangeCode: exchangeCodeProcedure,
  },
} as const;

export type Contract = typeof contract;
export type ContractInputs = InferContractRouterInputs<Contract>;
export type ContractOutputs = InferContractRouterOutputs<Contract>;

export const CONTRACT_VERSION = computeContractVersion(contract);

export const CONTRACT_COMMON_SCHEMAS = {
  OwnerIdentity: { schema: OwnerIdentitySchema },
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
  CreateOneTimeCodeOutput: { schema: CreateOneTimeCodeOutputSchema },
  ExchangeCodeInput: { schema: ExchangeCodeInputSchema },
  ExchangeCodeOutput: { schema: ExchangeCodeOutputSchema },
} as const;
