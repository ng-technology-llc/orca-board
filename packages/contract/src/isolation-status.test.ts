import { expect, it } from "vitest";
import {
  AgentSummarySchema,
  GetIsolationStatusOutputSchema,
  MachineIsolationStatusSchema,
  computeOverallIsolationState,
  shouldApplySegment6BoardEvent,
} from "./index.ts";

it("enforces self_check_failed failedChecks and isolated clean invariants", () => {
  expect(
    MachineIsolationStatusSchema.safeParse({
      machineCode: "m2",
      machineLabel: "orca-ai",
      state: "self_check_failed",
      checkedAt: "2026-12-07T12:00:00.000Z",
      failedChecks: [],
      dispatchHalted: true,
    }).success,
  ).toBe(false);

  expect(
    MachineIsolationStatusSchema.safeParse({
      machineCode: "m2",
      machineLabel: "orca-ai",
      state: "isolated",
      checkedAt: "2026-12-07T12:00:00.000Z",
      failedChecks: [{ checkName: "owner_home_access", summary: "readable" }],
      dispatchHalted: false,
    }).success,
  ).toBe(false);

  expect(
    MachineIsolationStatusSchema.safeParse({
      machineCode: "m2",
      machineLabel: "orca-ai",
      state: "self_check_failed",
      checkedAt: "2026-12-07T12:00:00.000Z",
      failedChecks: [{ checkName: "owner_home_access", summary: "owner home directory was readable" }],
      dispatchHalted: true,
    }).success,
  ).toBe(true);
});

it("enforces overallState consistency with machine isolation states", () => {
  const failedMachine = {
    machineCode: "m2" as const,
    machineLabel: "orca-ai",
    state: "self_check_failed" as const,
    checkedAt: "2026-12-07T12:00:00.000Z",
    failedChecks: [{ checkName: "loopback_firewall", summary: "loopback probe connected" }],
    dispatchHalted: true,
  };
  const isolatedMachine = {
    machineCode: "m3" as const,
    machineLabel: "gpu-ai",
    state: "isolated" as const,
    checkedAt: "2026-12-07T12:00:00.000Z",
    failedChecks: [],
    dispatchHalted: false,
  };
  expect(computeOverallIsolationState([])).toBe("no_ai_account");
  expect(computeOverallIsolationState([isolatedMachine])).toBe("isolated");
  expect(computeOverallIsolationState([isolatedMachine, failedMachine])).toBe("self_check_failed");

  expect(
    GetIsolationStatusOutputSchema.safeParse({
      serverTime: "2026-12-07T12:01:00.000Z",
      overallState: "isolated",
      machines: [isolatedMachine, failedMachine],
    }).success,
  ).toBe(false);

  expect(
    GetIsolationStatusOutputSchema.safeParse({
      serverTime: "2026-12-07T12:01:00.000Z",
      overallState: "self_check_failed",
      machines: [isolatedMachine, failedMachine],
    }).success,
  ).toBe(true);
});

it("applies isolation_status_changed as ephemeral SSE event and forbids ai_account on m1", () => {
  expect(
    shouldApplySegment6BoardEvent(
      {
        kind: "isolation_status_changed",
        seq: 4,
        serverTime: "2026-12-07T12:00:00.000Z",
        overallState: "self_check_failed",
      },
      4,
    ),
  ).toEqual({ apply: true, nextDurableSeq: 4, resync: false });

  const baseAgent = {
    id: "m1:t1",
    terminalId: "m1:t1",
    machineCode: "m1",
    machineLabel: null,
    projectId: "repo:0123456789abcdef01234567",
    name: "manual-claude",
    provider: "claude_code",
    status: "working",
    waitingKind: null,
    statusSince: "2026-12-07T12:00:00.000Z",
    activity: null,
    turnSeq: 1,
  } as const;

  expect(AgentSummarySchema.safeParse({ ...baseAgent, isolationMode: "ai_account" }).success).toBe(false);
  expect(AgentSummarySchema.safeParse({ ...baseAgent, isolationMode: "owner_account_manual" }).success).toBe(true);
  expect(AgentSummarySchema.safeParse({ ...baseAgent, isolationMode: "owner_account_degraded" }).success).toBe(true);
});
