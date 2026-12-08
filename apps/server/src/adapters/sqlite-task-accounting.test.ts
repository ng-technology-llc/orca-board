import { deriveRemoteProjectId } from "@orca-board/contract";
import { expect, it } from "vitest";
import { createSqliteStoreBundle } from "./sqlite-store-bundle.ts";

const PROJECT_ID = deriveRemoteProjectId("https://github.com/ng-technology-llc/orca-board.git") ?? "";
const TS_1 = "2026-12-07T17:00:00Z";
const TS_2 = "2026-12-07T17:05:00Z";

it("tracks idempotent owner interventions, rework rounds, and post-merge issues", () => {
  const { store } = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "/tmp/unused" });
  try {
    const init = store.taskAccounting.initTask({
      workGroupId: "m1:wg-112", projectId: PROJECT_ID, issueNumber: 112,
      track: "fast_track", budgetLimitTokens: 500_000, startedAt: TS_1,
    });
    expect(init.outcome).toBe("in_progress");
    const first = store.taskAccounting.recordOwnerIntervention({
      interventionId: "int:merge:1", workGroupId: "m1:wg-112", kind: "merge_decision", detail: "approve", recordedAt: TS_2,
    });
    const dup = store.taskAccounting.recordOwnerIntervention({
      interventionId: "int:merge:1", workGroupId: "m1:wg-112", kind: "merge_decision", detail: "approve", recordedAt: TS_2,
    });
    expect(first).toBe(true);
    expect(dup).toBe(false);
    expect(store.taskAccounting.incrementReworkRounds("m1:wg-112", TS_2)).toBe(1);
    const pm = store.taskAccounting.appendPostMergeIssue({
      recordId: "pmi:1", workGroupId: "m1:wg-112", linkedIssueNumber: 180, summary: "Regression", recordedAt: TS_2,
    });
    expect(pm?.postMergeIssueCount).toBe(1);
    const loaded = store.taskAccounting.getTask("m1:wg-112");
    expect(loaded?.ownerInterventionCount).toBe(1);
    expect(loaded?.reworkRounds).toBe(1);
    expect(loaded?.postMergeIssues).toHaveLength(1);
  } finally {
    store.close();
  }
});

it("updates token totals, role breakdown, outcome, and duration", () => {
  const { store } = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "/tmp/unused" });
  try {
    store.taskAccounting.initTask({
      workGroupId: "m1:wg-113", projectId: PROJECT_ID, issueNumber: 113,
      track: "fast_track", budgetLimitTokens: 500_000, startedAt: TS_1,
    });
    store.taskAccounting.updateTokenTotals({
      workGroupId: "m1:wg-113", inputTokens: 10_000, cacheCreationInputTokens: 1_000,
      cacheReadInputTokens: 20_000, outputTokens: 2_000, effectiveTokens: 14_000, estimatedTokens: 0,
      byRole: [{
        role: "worker", inputTokens: 10_000, cacheCreationInputTokens: 1_000,
        cacheReadInputTokens: 20_000, outputTokens: 2_000, effectiveTokens: 14_000, estimatedTokens: 0,
      }],
      updatedAt: TS_2,
    });
    store.taskAccounting.setTaskOutcome({
      workGroupId: "m1:wg-113", outcome: "completed", completedAt: TS_2, durationMs: 300_000, updatedAt: TS_2,
    });
    const loaded = store.taskAccounting.getTask("m1:wg-113");
    expect(loaded?.durationMs).toBe(300_000);
    expect(loaded?.tokenLedger.effectiveTokens).toBe(14_000);
    expect(loaded?.outcome).toBe("completed");
  } finally {
    store.close();
  }
});
