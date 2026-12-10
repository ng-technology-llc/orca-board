import { describe, expect, it } from "vitest";
import {
  AgentSummarySchema,
  BoardEventSchema,
  ListAgentsOutputSchema,
  OTHER_PROJECT_ID,
  OTHER_PROJECT_SUMMARY,
  deriveRemoteProjectId,
  isAgentMachineReachable,
} from "../index.ts";

const TS = "2026-12-06T12:00:00Z";
const REMOTE_PROJECT_ID =
  deriveRemoteProjectId("https://github.com/ng-technology-llc/orca-board.git") ??
  "";

function makeAgent(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: "m2:t3",
    terminalId: "m2:t3",
    machineCode: "m2",
    machineLabel: "studio-box",
    projectId: REMOTE_PROJECT_ID,
    name: "remote-worker",
    parentTerminalId: null,
    roleLabel: null,
    groupLabel: null,
    provider: "claude_code",
    status: "working",
    waitingKind: null,
    statusSince: TS,
    activity: "running tests",
    turnSeq: 2,
    ...overrides,
  };
}

describe("remote machine reachability contract (ADR 0014)", () => {
  it("supports optional machineReachable on remote agents and defaults omitted to reachable", () => {
    const unreachableM2 = makeAgent({ machineReachable: false });
    const reachableM2 = makeAgent({ id: "m2:t4", terminalId: "m2:t4", machineReachable: true });
    const omittedM2 = makeAgent({ id: "m2:t5", terminalId: "m2:t5" });

    expect(AgentSummarySchema.safeParse(unreachableM2).success).toBe(true);
    expect(AgentSummarySchema.safeParse(reachableM2).success).toBe(true);
    expect(AgentSummarySchema.safeParse(omittedM2).success).toBe(true);
    expect(isAgentMachineReachable({})).toBe(true);
    expect(isAgentMachineReachable({ machineReachable: true })).toBe(true);
    expect(isAgentMachineReachable({ machineReachable: false })).toBe(false);
    expect(
      ListAgentsOutputSchema.safeParse({
        serverTime: TS,
        latestSeq: 2,
        projects: [{ kind: "remote_repo", id: REMOTE_PROJECT_ID, machineCode: null, name: "orca-board", agents: [unreachableM2] }],
      }).success,
    ).toBe(true);
  });

  it("rejects unreachable local machine m1 and inconsistent reachability across same remote machine", () => {
    const unreachableM1 = makeAgent({
      id: "m1:t1", terminalId: "m1:t1", machineCode: "m1", machineLabel: null, machineReachable: false,
    });
    const unreachableM2 = makeAgent({ machineReachable: false });
    const reachableM2 = makeAgent({ id: "m2:t4", terminalId: "m2:t4", machineReachable: true });

    expect(AgentSummarySchema.safeParse(unreachableM1).success).toBe(false);
    expect(
      BoardEventSchema.safeParse({
        kind: "agent_upserted",
        seq: 3,
        serverTime: TS,
        project: { kind: "remote_repo", id: REMOTE_PROJECT_ID, machineCode: null, name: "orca-board" },
        agent: unreachableM1,
      }).success,
    ).toBe(false);
    expect(
      ListAgentsOutputSchema.safeParse({
        serverTime: TS,
        latestSeq: 3,
        projects: [{ kind: "remote_repo", id: REMOTE_PROJECT_ID, machineCode: null, name: "orca-board", agents: [unreachableM2, reachableM2] }],
      }).success,
    ).toBe(false);
  });
});

it("accepts a single cross-machine kind other group and rejects duplicate other groups", () => {
  expect(
    ListAgentsOutputSchema.safeParse({
      serverTime: TS,
      latestSeq: 2,
      projects: [
        {
          ...OTHER_PROJECT_SUMMARY,
          agents: [
            makeAgent({ id: "m1:t8", terminalId: "m1:t8", machineCode: "m1", machineLabel: null, projectId: OTHER_PROJECT_ID }),
            makeAgent({ id: "m2:t8", terminalId: "m2:t8", machineCode: "m2", projectId: OTHER_PROJECT_ID }),
          ],
        },
      ],
    }).success,
  ).toBe(true);
  expect(
    ListAgentsOutputSchema.safeParse({
      serverTime: TS,
      latestSeq: 2,
      projects: [
        { ...OTHER_PROJECT_SUMMARY, agents: [makeAgent({ id: "m1:t8", terminalId: "m1:t8", machineCode: "m1", machineLabel: null, projectId: OTHER_PROJECT_ID })] },
        { ...OTHER_PROJECT_SUMMARY, agents: [makeAgent({ id: "m2:t8", terminalId: "m2:t8", machineCode: "m2", projectId: OTHER_PROJECT_ID })] },
      ],
    }).success,
  ).toBe(false);
});
