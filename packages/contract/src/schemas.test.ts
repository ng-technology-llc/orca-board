import { describe, expect, it } from "vitest";
import {
  AGENT_NOT_FOUND_ERROR,
  AGENT_PROVIDERS,
  AgentSummarySchema,
  ApiErrorSchema,
  COMMON_ERRORS,
  ExchangeCodeInputSchema,
  ExchangeCodeOutputSchema,
  INVALID_ONE_TIME_CODE_ERROR,
  IdentitySchema,
  ListAgentsOutputSchema,
  MarkAgentReadInputSchema,
  MarkAgentReadOutputSchema,
  ProjectGroupSchema,
  WAITING_KINDS,
} from "./index.ts";

const TS = "2026-12-06T12:00:00Z";
const VALID_TOKEN = "orca_tok_abcdefghijklmnopqrstuvwxyz0123456789";
const GH_PROJECT_ID = "gh:ng-technology-llc/orca-board";
const LOCAL_M1_PROJECT_ID = "local:m1:a1b2c3d4";

function makeWorkingAgent(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: "m1:t3",
    terminalId: "m1:t3",
    machineCode: "m1",
    projectId: GH_PROJECT_ID,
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

function buildWaitingAgents(): readonly unknown[] {
  return WAITING_KINDS.map((kind, idx) => ({
    id: `m1:wait-${String(idx)}`,
    terminalId: `m1:term-w-${String(idx)}`,
    machineCode: "m1",
    projectId: GH_PROJECT_ID,
    name: `wait-${kind}`,
    provider: AGENT_PROVIDERS[idx % AGENT_PROVIDERS.length],
    status: "waiting",
    waitingKind: kind,
    statusSince: TS,
    activity: null,
    turnSeq: 0,
  }));
}

function buildMultiMachineListPayload(): unknown {
  const remoteAgent = makeWorkingAgent({
    id: "box:t3",
    terminalId: "box:t3",
    machineCode: "box",
    name: "remote-worker",
  });
  return {
    serverTime: TS,
    latestSeq: 12,
    projects: [
      {
        kind: "github_repo",
        id: GH_PROJECT_ID,
        machineCode: null,
        name: "orca-board",
        agents: [
          ...buildWaitingAgents(),
          makeWorkingAgent({ status: "new_reply" }),
          remoteAgent,
          makeWorkingAgent({ id: "m1:t4", terminalId: "m1:t4", status: "error", activity: null }),
          makeWorkingAgent({ id: "m1:t5", terminalId: "m1:t5", status: "idle" }),
          makeWorkingAgent({ id: "m1:t6", terminalId: "m1:t6", status: "unreported" }),
        ],
      },
      {
        kind: "local",
        id: LOCAL_M1_PROJECT_ID,
        machineCode: "m1",
        name: "scratch-folder",
        agents: [makeWorkingAgent({ id: "m1:t7", terminalId: "m1:t7", projectId: LOCAL_M1_PROJECT_ID })],
      },
      {
        kind: "local",
        id: "local:box:a1b2c3d4",
        machineCode: "box",
        name: "scratch-folder",
        agents: [
          makeWorkingAgent({
            id: "box:t7",
            terminalId: "box:t7",
            machineCode: "box",
            projectId: "local:box:a1b2c3d4",
          }),
        ],
      },
    ],
  };
}

const INVALID_PROJECT_GROUPS: readonly unknown[] = [
  {
    kind: "github_repo",
    id: GH_PROJECT_ID,
    machineCode: "m1",
    name: "orca-board",
    agents: [],
  },
  {
    kind: "local",
    id: LOCAL_M1_PROJECT_ID,
    machineCode: null,
    name: "scratch",
    agents: [],
  },
  {
    kind: "local",
    id: LOCAL_M1_PROJECT_ID,
    machineCode: "box",
    name: "scratch",
    agents: [],
  },
  {
    kind: "local",
    id: LOCAL_M1_PROJECT_ID,
    machineCode: "m1",
    name: "scratch",
    agents: [
      makeWorkingAgent({
        id: "box:t3",
        terminalId: "box:t3",
        machineCode: "box",
        projectId: LOCAL_M1_PROJECT_ID,
      }),
    ],
  },
  {
    kind: "github_repo",
    id: GH_PROJECT_ID,
    machineCode: null,
    name: "orca-board",
    agents: [makeWorkingAgent(), makeWorkingAgent()],
  },
];

describe("agents.list output schema", () => {
  it("groups same GitHub repo agents across machines together and keeps local projects separate", () => {
    expect(
      ListAgentsOutputSchema.safeParse(buildMultiMachineListPayload()).success,
    ).toBe(true);
  });

  it("rejects invalid waitingKind, empty activity, and machine mismatches", () => {
    const badAgents = [
      makeWorkingAgent({ status: "waiting", waitingKind: null }),
      makeWorkingAgent({ status: "working", waitingKind: "approval" }),
      makeWorkingAgent({ activity: "" }),
      makeWorkingAgent({ id: "box:t3" }),
      makeWorkingAgent({ terminalId: "box:t3" }),
      makeWorkingAgent({ projectId: "local:box:a1b2c3d4" }),
    ];
    for (const bad of badAgents) {
      expect(AgentSummarySchema.safeParse(bad).success).toBe(false);
    }
  });

  it("rejects cross-machine agents in local projects, invalid project machineCode, and duplicates", () => {
    for (const bad of INVALID_PROJECT_GROUPS) {
      expect(ProjectGroupSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("agents.markRead schemas", () => {
  it("accepts valid machine-scoped inputs and outputs", () => {
    expect(
      MarkAgentReadInputSchema.safeParse({ agentId: "box:t3", upToTurn: 4 })
        .success,
    ).toBe(true);
    expect(
      MarkAgentReadOutputSchema.safeParse({
        agentId: "box:t3",
        readUpToTurn: 4,
        status: "idle",
        changed: true,
      }).success,
    ).toBe(true);
  });

  it("rejects bare terminal ids and non-positive upToTurn", () => {
    expect(MarkAgentReadInputSchema.safeParse({ agentId: "t3" }).success).toBe(
      false,
    );
    expect(
      MarkAgentReadInputSchema.safeParse({ agentId: "box:t3", upToTurn: 0 })
        .success,
    ).toBe(false);
  });
});

describe("auth.exchangeCode and Identity schemas", () => {
  it("accepts valid exchangeCode and all three identity variants", () => {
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
        machineCode: "box",
        projectId: GH_PROJECT_ID,
        workGroupId: "box:wg-1",
        issueNumber: 54,
      }).success,
    ).toBe(true);
    expect(
      IdentitySchema.safeParse({
        kind: "standalone_agent",
        machineCode: "box",
        agentId: "box:t9",
      }).success,
    ).toBe(true);
  });

  it("rejects weak codes and cross-machine local project role scopes", () => {
    expect(ExchangeCodeInputSchema.safeParse({ code: "short" }).success).toBe(
      false,
    );
    expect(
      IdentitySchema.safeParse({
        kind: "role",
        role: "worker",
        machineCode: "box",
        projectId: LOCAL_M1_PROJECT_ID,
        workGroupId: "box:wg-1",
        issueNumber: 54,
      }).success,
    ).toBe(false);
  });
});

describe("unified 4-field error schemas", () => {
  it("validates unified ApiError payloads and per-code error data schemas", () => {
    expect(
      ApiErrorSchema.safeParse({
        code: "AGENT_NOT_FOUND",
        params: { agentId: "box:t3" },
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
        params: { agentId: "box:t3" },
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
