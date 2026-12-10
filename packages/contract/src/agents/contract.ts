import {
  eventIterator,
  type InferContractRouterInputs,
  type InferContractRouterOutputs,
} from "@orpc/contract";
import {
  AGENT_NOT_FOUND_ERROR,
  DEVICE_NOT_FOUND_ERROR,
  INVALID_ONE_TIME_CODE_ERROR,
  RATE_LIMITED_ERROR,
} from "../api-definition/errors.ts";
import {
  CreatePairingInputSchema,
  CreatePairingOutputSchema,
  DeviceSummarySchema,
  ExchangePairingInputSchema,
  ExchangePairingOutputSchema,
  ListDevicesOutputSchema,
  PAIRING_EXCHANGE_RATE_LIMIT,
  RevokeDeviceInputSchema,
  RevokeDeviceOutputSchema,
} from "./devices.ts";
import {
  AgentActivityEventSchema,
  AgentRemovedEventSchema,
  AgentUpsertedEventSchema,
  BoardEventSchema,
  SnapshotEventSchema,
  SubscribeEventsInputSchema,
} from "./events.ts";
import { IdentitySchema, OwnerIdentitySchema } from "../shared/identity.ts";
import { defineProcedure } from "../api-definition/procedure.ts";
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
import { PlainTerminalSummarySchema } from "../terminals/terminals.ts";
import { computeContractVersion } from "../api-definition/version.ts";

export const listAgentsProcedure = defineProcedure({
  method: "GET",
  path: "/agents",
  summary: "List all agents and plain terminals grouped by project",
  description:
    "Returns active or recently errored agents and live non-AI plain terminals managed by herdr-core grouped by non-empty projects (remote_repo projects merge same normalized origin across machines; local projects are separated by machine and hashed repo path; on each machine, terminals sharing a non-empty `group` label form a work group regardless of `role` and all resolve to the repository project with the most group members—breaking ties by ascending project id and keeping the group's last resolved project while members temporarily leave repositories until every member of that group disappears, or falling back to standard non-repo resolution if the group has never had a member in a repository; other merges terminals outside any repository across machines when neither the terminal nor an ancestor belongs to a repository or resolved work group, stopping parent traversal at the first group-member ancestor). Plain terminals (terminals) are owner-only (placed below agents, collapsed by default, read-only, with executable basename in command and home-scrubbed title); non-owner callers must never receive terminals (omitted or empty). Remote items on an unreachable machine keep their last known status with machineReachable=false (omitted or true means reachable; local host m1 cannot be unreachable). Results are scoped by caller identity: owner sees all projects, plain terminals, machineLabel, and activity; role sees only its bound projectId with machineLabel=null and no plain terminals; standalone_agent sees only its own agentId with machineLabel=null and no plain terminals.",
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
    "Segment 1 unauthenticated exchange endpoint (replaced by POST /pairing/exchange when #68 merges segment2Contract into contract so only one exchange endpoint exists). Globally rate-limited to 1 request per second (429 RATE_LIMITED) without invalidating the active code on wrong guesses. Consumes a short-lived one-time code issued by POST /auth/one-time-code and returns a bearer token bound strictly to the owner identity.",
  tags: ["auth"],
  access: {
    auth: "one_time_code",
  },
  cli: { exposeToAiCli: false },
  rateLimit: PAIRING_EXCHANGE_RATE_LIMIT,
})
  .errors({
    ...INVALID_ONE_TIME_CODE_ERROR,
    ...RATE_LIMITED_ERROR,
  })
  .input(ExchangeCodeInputSchema)
  .output(ExchangeCodeOutputSchema);

export const createPairingProcedure = defineProcedure({
  method: "POST",
  path: "/pairing",
  summary: "Start a device pairing session",
  description:
    "Owner-only endpoint requiring a bearer credential (called from a paired board or host orca pair outside herdr-core terminals). Creates a single active pairing session (180s default TTL, replacing any prior pending session) returning both a URL-safe one-time code for #code= QR links and an 8-character Crockford Base32 short code (~40 bits entropy) for iPhone/iPad Home Screen pairing. Returns 401 UNAUTHORIZED when the bearer credential is invalid or the calling device was revoked (board clients must clear local credentials and in-memory state and return to pairing).",
  tags: ["pairing"],
  access: {
    auth: "bearer",
    allowedIdentities: ["owner"],
  },
  cli: { exposeToAiCli: false },
})
  .input(CreatePairingInputSchema)
  .output(CreatePairingOutputSchema);

export const exchangePairingProcedure = defineProcedure({
  method: "POST",
  path: "/pairing/exchange",
  summary:
    "Exchange a pairing code or short code for a device bearer credential",
  description:
    "The sole unauthenticated API endpoint in Segment 2 (replaces Segment 1 POST /auth/exchange when #68 merges segment2Contract into contract; shared by orca pair, orca open, and the board). Alongside static board shell assets (index_html/manifest/icons/service_worker/scripts/styles/fonts carrying no business data), no other route may bypass bearer auth; loopback source addresses and proxy identity headers are never trusted. Globally rate-limited to 1 request per second (429 RATE_LIMITED) without invalidating the active pairing session on wrong guesses. Consumes either one_time_code or canonical 8-character Crockford Base32 short_code and returns a non-expiring 256-bit owner device bearer token (expiresAt: null) and device summary.",
  tags: ["pairing"],
  access: {
    auth: "one_time_code",
  },
  cli: { exposeToAiCli: false },
  rateLimit: PAIRING_EXCHANGE_RATE_LIMIT,
})
  .errors({
    ...INVALID_ONE_TIME_CODE_ERROR,
    ...RATE_LIMITED_ERROR,
  })
  .input(ExchangePairingInputSchema)
  .output(ExchangePairingOutputSchema);

export const listDevicesProcedure = defineProcedure({
  method: "GET",
  path: "/devices",
  summary: "List all active paired devices",
  description:
    "Owner-only endpoint returning all active paired devices with id, name, pairedAt, and lastUsedAt, plus serverTime and currentDeviceId (null for host CLI calls). Returns 401 UNAUTHORIZED when the bearer credential is invalid or the calling device was revoked (board clients must clear local credentials and in-memory state and return to pairing).",
  tags: ["devices"],
  access: {
    auth: "bearer",
    allowedIdentities: ["owner"],
  },
  cli: { exposeToAiCli: false },
}).output(ListDevicesOutputSchema);

export const revokeDeviceProcedure = defineProcedure({
  method: "DELETE",
  path: "/devices/{deviceId}",
  summary: "Revoke a paired device and terminate its active streams",
  description:
    "Owner-only endpoint that permanently revokes a paired device by deviceId. The server immediately closes all active SSE event streams registered to that device, and every subsequent call presenting its credential returns 401 UNAUTHORIZED (causing the board client to wipe stored credentials and in-memory state and return to pairing). Returns 404 DEVICE_NOT_FOUND if the device does not exist or was already revoked.",
  tags: ["devices"],
  access: {
    auth: "bearer",
    allowedIdentities: ["owner"],
  },
  cli: { exposeToAiCli: false },
})
  .errors(DEVICE_NOT_FOUND_ERROR)
  .input(RevokeDeviceInputSchema)
  .output(RevokeDeviceOutputSchema);

/**
 * Active Segment 1 contract router implemented by #55 (`apps/server`) and
 * #56 (`apps/cli`). Segment 2 pairing and device procedures are exported
 * separately via `segment2Contract` and will be merged into `contract` by #68
 * (replacing `auth.createOneTimeCode` and `auth.exchangeCode`).
 */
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

/**
 * Segment 2 pairing and device management sub-contract (ADR 0014).
 * Merged into `contract` by #68 while retiring Segment 1 `auth.*` so
 * `pairing.exchange` remains the sole unauthenticated exchange endpoint.
 */
export const segment2Contract = {
  pairing: {
    create: createPairingProcedure,
    exchange: exchangePairingProcedure,
  },
  devices: {
    list: listDevicesProcedure,
    revoke: revokeDeviceProcedure,
  },
} as const;

export type Segment2Contract = typeof segment2Contract;
export type Segment2ContractInputs = InferContractRouterInputs<Segment2Contract>;
export type Segment2ContractOutputs = InferContractRouterOutputs<Segment2Contract>;

export const SEGMENT2_CONTRACT_VERSION = computeContractVersion(segment2Contract);

export const CONTRACT_COMMON_SCHEMAS = {
  OwnerIdentity: { schema: OwnerIdentitySchema },
  Identity: { schema: IdentitySchema },
  AgentSummary: { schema: AgentSummarySchema },
  PlainTerminalSummary: { schema: PlainTerminalSummarySchema },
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

export const SEGMENT2_COMMON_SCHEMAS = {
  DeviceSummary: { schema: DeviceSummarySchema },
  CreatePairingInput: { schema: CreatePairingInputSchema },
  CreatePairingOutput: { schema: CreatePairingOutputSchema },
  ExchangePairingInput: { schema: ExchangePairingInputSchema },
  ExchangePairingOutput: { schema: ExchangePairingOutputSchema },
  ListDevicesOutput: { schema: ListDevicesOutputSchema },
  RevokeDeviceInput: { schema: RevokeDeviceInputSchema },
  RevokeDeviceOutput: { schema: RevokeDeviceOutputSchema },
} as const;
