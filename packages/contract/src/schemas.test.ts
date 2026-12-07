import { describe, expect, it } from "vitest";
import {
  AGENT_NOT_FOUND_ERROR,
  AGENT_PROVIDERS,
  AgentIdSchema,
  AgentSummarySchema,
  ApiErrorSchema,
  COMMON_ERRORS,
  ExchangeCodeInputSchema,
  ExchangeCodeOutputSchema,
  INVALID_ONE_TIME_CODE_ERROR,
  IdentitySchema,
  ListAgentsOutputSchema,
  MachineCodeSchema,
  MarkAgentReadInputSchema,
  MarkAgentReadOutputSchema,
  ProjectGroupSchema,
  WAITING_KINDS,
  extractMachineCode,
  isScopedToMachine,
} from "./index.ts";

const TS = "2026-12-06T12:00:00Z";
const VALID_TOKEN = "orca_tok_abcdefghijklmnopqrstuvwxyz0123456789";

function makeWorkingAgent(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: "m1:agent-1",
    terminalId: "m1:term-1",
    machineCode: "m1",
    projectId: "m1:proj-orca",
    name: "worker-1",
    provider: "claude_code",
    status: "working",
    waitingKind: null,
    statusSince: TS,
    activity: "running tests",
    turnSeq: 2,
    ...overrides,
  };
}

describe("identifiers", () => {
  it("accepts machine codes and machine-scoped identifiers", () => {
    expect(MachineCodeSchema.safeParse("m1").success).toBe(true);
    expect(MachineCodeSchema.safeParse("local_01").success).toBe(true);
    expect(AgentIdSchema.safeParse("m1:agent-1").success).toBe(true);
    expect(extractMachineCode("m1:agent-1")).toBe("m1");
    expect(isScopedToMachine("m1:agent-1", "m1")).toBe(true);
    expect(isScopedToMachine("m2:agent-1", "m1")).toBe(false);
    expect(extractMachineCode("no-colon")).toBe("");
  });

  it("rejects unscoped ids, hostnames with dots, and uppercase machine codes", () => {
    expect(MachineCodeSchema.safeParse("M1").success).toBe(false);
    expect(MachineCodeSchema.safeParse("host.local").success).toBe(false);
    expect(MachineCodeSchema.safeParse("192.168.1.1").success).toBe(false);
    expect(AgentIdSchema.safeParse("agent-1").success).toBe(false);
    expect(AgentIdSchema.safeParse("M1:agent-1").success).toBe(false);
    expect(AgentIdSchema.safeParse("m1:").success).toBe(false);
  });
});

function buildValidListAgentsPayload(): unknown {
  const waitingAgents = WAITING_KINDS.map((kind, idx) => ({
    id: `m1:wait-${String(idx)}`,
    terminalId: `m1:term-w-${String(idx)}`,
    machineCode: "m1",
    projectId: "m1:proj-orca",
    name: `wait-${kind}`,
    provider: AGENT_PROVIDERS[idx % AGENT_PROVIDERS.length],
    status: "waiting",
    waitingKind: kind,
    statusSince: TS,
    activity: null,
    turnSeq: 0,
  }));

  return {
    serverTime: TS,
    latestSeq: 12,
    projects: [
      {
        id: "m1:proj-orca",
        machineCode: "m1",
        name: "orca-board",
        agents: [
          ...waitingAgents,
          makeWorkingAgent({ status: "new_reply" }),
          makeWorkingAgent({ id: "m1:agent-2", status: "error", activity: null }),
          makeWorkingAgent({ id: "m1:agent-3", status: "idle" }),
          makeWorkingAgent({ id: "m1:agent-4", status: "unreported" }),
        ],
      },
    ],
  };
}

describe("agents.list output schema", () => {
  it("accepts valid grouped list with waiting and non-waiting agents", () => {
    expect(
      ListAgentsOutputSchema.safeParse(buildValidListAgentsPayload()).success,
    ).toBe(true);
  });

  it("rejects invalid waitingKind combinations and empty activity strings", () => {
    const badAgents = [
      makeWorkingAgent({ status: "waiting", waitingKind: null }),
      makeWorkingAgent({ status: "working", waitingKind: "approval" }),
      makeWorkingAgent({ activity: "" }),
      makeWorkingAgent({ id: "m2:agent-1" }),
      makeWorkingAgent({ terminalId: "m2:term-1" }),
      makeWorkingAgent({ projectId: "m2:proj-orca" }),
    ];
    for (const bad of badAgents) {
      expect(AgentSummarySchema.safeParse(bad).success).toBe(false);
    }
  });

  it("rejects duplicate agent ids and duplicate project ids", () => {
    expect(
      ProjectGroupSchema.safeParse({
        id: "m1:proj-orca",
        machineCode: "m1",
        name: "orca-board",
        agents: [makeWorkingAgent(), makeWorkingAgent()],
      }).success,
    ).toBe(false);
    expect(
      ListAgentsOutputSchema.safeParse({
        serverTime: TS,
        latestSeq: 0,
        projects: [
          { id: "m1:proj-a", machineCode: "m1", name: "a", agents: [] },
          { id: "m1:proj-a", machineCode: "m1", name: "a2", agents: [] },
        ],
      }).success,
    ).toBe(false);
  });
});

describe("agents.markRead schemas", () => {
  it("accepts valid inputs and outputs", () => {
    expect(
      MarkAgentReadInputSchema.safeParse({ agentId: "m1:agent-1" }).success,
    ).toBe(true);
    expect(
      MarkAgentReadInputSchema.safeParse({
        agentId: "m1:agent-1",
        upToTurn: 4,
      }).success,
    ).toBe(true);
    expect(
      MarkAgentReadOutputSchema.safeParse({
        agentId: "m1:agent-1",
        readUpToTurn: 4,
        status: "idle",
        changed: true,
      }).success,
    ).toBe(true);
  });

  it("rejects invalid agentId, non-positive upToTurn, and unknown keys", () => {
    expect(
      MarkAgentReadInputSchema.safeParse({ agentId: "agent-1" }).success,
    ).toBe(false);
    expect(
      MarkAgentReadInputSchema.safeParse({
        agentId: "m1:agent-1",
        upToTurn: 0,
      }).success,
    ).toBe(false);
    expect(
      MarkAgentReadInputSchema.safeParse({
        agentId: "m1:agent-1",
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      MarkAgentReadOutputSchema.safeParse({
        agentId: "m1:agent-1",
        readUpToTurn: -1,
        status: "idle",
        changed: false,
      }).success,
    ).toBe(false);
  });
});

describe("auth.exchangeCode and Identity schemas", () => {
  it("accepts valid one-time code exchange and all three identity variants", () => {
    expect(
      ExchangeCodeInputSchema.safeParse({ code: "abcDEF0123456789_-" }).success,
    ).toBe(true);
    expect(
      ExchangeCodeOutputSchema.safeParse({
        token: VALID_TOKEN,
        tokenType: "Bearer",
        identity: { kind: "owner" },
        expiresAt: null,
      }).success,
    ).toBe(true);
    expect(
      IdentitySchema.safeParse({
        kind: "role",
        role: "worker",
        machineCode: "m1",
        projectId: "m1:proj-1",
        workGroupId: "m1:wg-1",
        issueNumber: 54,
      }).success,
    ).toBe(true);
    expect(
      IdentitySchema.safeParse({
        kind: "standalone_agent",
        machineCode: "m1",
        agentId: "m1:agent-9",
      }).success,
    ).toBe(true);
  });

  it("rejects weak codes, malformed tokens, and mismatched identity scopes", () => {
    expect(ExchangeCodeInputSchema.safeParse({ code: "short" }).success).toBe(
      false,
    );
    expect(
      ExchangeCodeInputSchema.safeParse({
        code: "invalid code with spaces 1234",
      }).success,
    ).toBe(false);
    expect(
      ExchangeCodeOutputSchema.safeParse({
        token: "too-short",
        tokenType: "Bearer",
        identity: { kind: "owner" },
        expiresAt: TS,
      }).success,
    ).toBe(false);
    expect(
      IdentitySchema.safeParse({
        kind: "role",
        role: "worker",
        machineCode: "m1",
        projectId: "m2:proj-1",
        workGroupId: "m1:wg-1",
        issueNumber: 54,
      }).success,
    ).toBe(false);
  });
});

describe("unified 4-field error schemas", () => {
  it("validates unified ApiError payloads and rejects missing fields", () => {
    expect(
      ApiErrorSchema.safeParse({
        code: "AGENT_NOT_FOUND",
        params: { agentId: "m1:agent-1" },
        retryable: false,
        aiHint: "verify_agent_id",
      }).success,
    ).toBe(true);
    expect(
      ApiErrorSchema.safeParse({
        code: "AGENT_NOT_FOUND",
        params: {},
        retryable: false,
      }).success,
    ).toBe(false);
    expect(
      COMMON_ERRORS.CONTRACT_VERSION_MISMATCH.data.safeParse({
        params: { clientVersion: "v1-old", serverVersion: "v1-new" },
        retryable: false,
        aiHint: "restart_cli",
      }).success,
    ).toBe(true);
    expect(
      AGENT_NOT_FOUND_ERROR.AGENT_NOT_FOUND.data.safeParse({
        params: { agentId: "m1:agent-1" },
        retryable: false,
        aiHint: "verify_agent_id",
      }).success,
    ).toBe(true);
    expect(
      INVALID_ONE_TIME_CODE_ERROR.INVALID_ONE_TIME_CODE.data.safeParse({
        params: {},
        retryable: true,
        aiHint: "refresh_one_time_code",
      }).success,
    ).toBe(false);
  });
});
