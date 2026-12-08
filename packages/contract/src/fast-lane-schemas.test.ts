import { expect, it } from "vitest";
import {
  CreateFastTrackWorkGroupInputSchema,
  DecideMergeInputSchema,
  ListTaskAccountingOutputSchema,
  MergePolicySchema,
  SUB_TASK_STATES,
  TaskAccountingRecordSchema,
  deriveRemoteProjectId,
} from "./index.ts";

const PROJECT_ID = deriveRemoteProjectId("https://github.com/ng-technology-llc/orca-board.git") ?? "";
const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const TS = "2026-12-07T16:30:00Z";

it("validates fast-track creation with at most 3 allowedPaths and required issue spec fields", () => {
  expect(
    CreateFastTrackWorkGroupInputSchema.safeParse({
      projectId: PROJECT_ID, issueNumber: 112, title: "Fix minor button alignment",
      goal: "Align icon spacing in board row", nonGoals: "Do not change layout",
      verificationCriteria: "Unit test passes",
      allowedPaths: ["apps/board/src/row.tsx", "apps/board/src/row.test.tsx"],
    }).success,
  ).toBe(true);

  expect(
    CreateFastTrackWorkGroupInputSchema.safeParse({
      projectId: PROJECT_ID, issueNumber: 112, title: "Too broad",
      goal: "Touch four files", nonGoals: "None", verificationCriteria: "Tests pass",
      allowedPaths: ["a.ts", "b.ts", "c.ts", "d.ts"],
    }).success,
  ).toBe(false);
});

it("includes fast-lane sub-task states and validates commit-pinned merge decisions", () => {
  expect(SUB_TASK_STATES).toContain("awaiting_owner_merge_approval");
  expect(SUB_TASK_STATES).toContain("escalated_to_full_track");
  expect(
    DecideMergeInputSchema.safeParse({
      workGroupId: "m1:wg-112", issueNumber: 112, expectedCommitSha: SHA, decision: "approve",
    }).success,
  ).toBe(true);
  expect(
    DecideMergeInputSchema.safeParse({
      workGroupId: "m1:wg-112", issueNumber: 112, expectedCommitSha: "not-a-sha", decision: "approve",
    }).success,
  ).toBe(false);
  expect(MergePolicySchema.safeParse({ autoMergeEnabled: false, source: "config_default", updatedAt: TS }).success).toBe(true);
});

it("validates per-task accounting records and aggregate summary output", () => {
  const record = TaskAccountingRecordSchema.parse({
    workGroupId: "m1:wg-112", projectId: PROJECT_ID, issueNumber: 112, track: "fast_track",
    outcome: "completed", startedAt: TS, completedAt: TS, durationMs: 42_000,
    tokenLedger: {
      inputTokens: 10_000, cacheCreationInputTokens: 2_000, cacheReadInputTokens: 40_000,
      outputTokens: 3_000, effectiveTokens: 17_000, estimatedTokens: 0,
      budgetLimitTokens: 2_000_000, budgetExceeded: false,
      byRole: [{
        role: "worker", inputTokens: 6_000, cacheCreationInputTokens: 1_000,
        cacheReadInputTokens: 20_000, outputTokens: 2_000, effectiveTokens: 10_000, estimatedTokens: 0,
      }],
    },
    ownerInterventionCount: 1, reworkRounds: 0, postMergeIssueCount: 0, postMergeIssues: [], updatedAt: TS,
  });
  const list = ListTaskAccountingOutputSchema.parse({
    serverTime: TS,
    summary: {
      totalTasks: 1, completedTasks: 1, escalatedTasks: 0, haltedTasks: 0,
      totalEffectiveTokens: 17_000, totalOwnerInterventions: 1, totalReworkRounds: 0,
      totalPostMergeIssues: 0, averageDurationMs: 42_000,
    },
    tasks: [record],
  });
  expect(list.tasks).toHaveLength(1);
});
