import { deriveRemoteProjectId } from "@orca-board/contract";
import { expect, it } from "vitest";
import { createSqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import { createTaskAccountingService } from "./task-accounting-service.ts";

const PROJECT_ID = deriveRemoteProjectId("https://github.com/ng-technology-llc/orca-board.git") ?? "";

it("aggregates tokens, owner interventions, rework rounds, duration, and post-merge issues across tasks", () => {
  const { store } = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "/tmp/unused" });
  let clockMs = Date.parse("2026-12-07T18:00:00Z");
  const service = createTaskAccountingService({
    store: store.taskAccounting,
    getCacheReadWeightBps: () => 500,
    now: () => new Date(clockMs),
  });
  try {
    service.initializeTask({
      workGroupId: "m1:wg-112",
      projectId: PROJECT_ID,
      issueNumber: 112,
      track: "fast_track",
      budgetLimitTokens: 2_000,
    });
    const agyTurn = JSON.stringify({ type: "PLANNER_RESPONSE", input_tokens: 1500, output_tokens: 800, cache_read_tokens: 0 });
    const usageRes = service.syncRoleConversationUsage({
      workGroupId: "m1:wg-112",
      agentId: "m2:worker-1",
      role: "worker",
      provider: "agy",
      conversationText: `${agyTurn}\n`,
    });
    expect(usageRes?.budgetExceeded).toBe(true);
    expect(usageRes?.deltaEffectiveTokens).toBe(2300);

    expect(
      service.recordOwnerIntervention({
        workGroupId: "m1:wg-112",
        interventionKey: "merge:m1:wg-112:1",
        kind: "merge_decision",
        detail: "approved",
      }),
    ).toBe(true);
    service.incrementReworkRound("m1:wg-112");
    clockMs += 120_000;
    const done = service.completeTask("m1:wg-112", "completed");
    expect(done?.durationMs).toBe(120_000);

    const pm = service.recordPostMergeIssue({
      workGroupId: "m1:wg-112",
      linkedIssueNumber: 201,
      summary: "Follow-up edge case",
    });
    expect(pm?.postMergeIssueCount).toBe(1);

    const listed = service.listTaskAccounting({ projectId: PROJECT_ID });
    expect(listed.summary.totalTasks).toBe(1);
    expect(listed.summary.completedTasks).toBe(1);
    expect(listed.summary.totalEffectiveTokens).toBe(2300);
    expect(listed.summary.totalOwnerInterventions).toBe(1);
    expect(listed.summary.totalReworkRounds).toBe(1);
    expect(listed.summary.totalPostMergeIssues).toBe(1);
    expect(listed.summary.averageDurationMs).toBe(120_000);
  } finally {
    store.close();
  }
});
