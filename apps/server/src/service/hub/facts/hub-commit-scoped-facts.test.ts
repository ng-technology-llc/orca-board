import type { HubTriggerEvent } from "@orca-board/contract";
import { expect, it } from "vitest";
import { z } from "zod";
import { HubSimWorld } from "../hub-sim-driver.ts";
import { SIM_IDS } from "../hub-sim-env.ts";
import type { HubTransitionRule } from "../hub-types.ts";
import { DEFAULT_HUB_RULES } from "../hub-wake-rules.ts";

const PR = 501;

const FactRowSchema = z.object({
  scope_key: z.string(),
  fact_category: z.string(),
  commit_sha: z.string(),
  fact_event: z.string(),
  subject_key: z.string(),
});

const RULES_WITH_MERGE_REWORK: readonly HubTransitionRule[] = [
  ...DEFAULT_HUB_RULES,
  {
    ruleId: "wr:fx-st-merge-rework",
    layer: "sub_task",
    tracks: ["full"],
    fromState: "awaiting_merge",
    triggerEvent: "verification_rejected",
    toState: "rework_required",
    targetRole: null,
    promptTemplateKey: null,
    counterScope: "sub_task",
    maxTriggerCount: null,
  },
];

let seq = 0;

async function sendSubTask(
  world: HubSimWorld,
  triggerEvent: HubTriggerEvent,
  subjectKey: string,
  payload?: Readonly<Record<string, unknown>>,
): Promise<void> {
  seq += 1;
  await world.hub.handleEvent({
    eventId: `ev:261-extra:${String(seq)}`,
    layer: "sub_task",
    triggerEvent,
    projectId: SIM_IDS.projectId,
    workGroupId: SIM_IDS.wg1,
    issueNumber: 101,
    subjectKey,
    ...(payload !== undefined ? { payload } : {}),
  });
}

function readFacts(world: HubSimWorld): readonly z.infer<typeof FactRowSchema>[] {
  return world.db
    .prepare(
      "SELECT scope_key, fact_category, commit_sha, fact_event, subject_key FROM hub_known_facts ORDER BY scope_key, fact_category, commit_sha",
    )
    .all()
    .map((row) => FactRowSchema.parse(row));
}

async function withWorld(
  fn: (world: HubSimWorld) => Promise<void>,
  rules?: readonly HubTransitionRule[],
): Promise<void> {
  const world = new HubSimWorld(rules === undefined ? {} : { rules });
  try {
    await world.hub.start();
    await fn(world);
    expect(world.violations).toEqual([]);
  } finally {
    world.close();
  }
}

it("verification_passed 按 commit_sha 分格：旧 SHA 事实在返工进入新 SHA 时既不重放也拒绝直达，新 SHA 事实并存且正常推进", async () => {
  await withWorld(async (world) => {
    await sendSubTask(world, "worker_completed", `${String(PR)}:sha_A`);
    await sendSubTask(world, "ci_passed", `${String(PR)}:sha_A`);
    await sendSubTask(world, "verification_passed", `${String(PR)}:sha_A`);
    expect(world.hub.getSubTask(SIM_IDS.wg1, 101)?.state).toBe("awaiting_merge");

    // Rework to sha_B while verification_passed(sha_A) remains in hub_known_facts
    await sendSubTask(world, "verification_rejected", `${String(PR)}:sha_A`);
    await sendSubTask(world, "worker_completed", `${String(PR)}:sha_B`);
    await sendSubTask(world, "ci_passed", `${String(PR)}:sha_B`);
    expect(world.hub.getSubTask(SIM_IDS.wg1, 101)?.state).toBe("awaiting_verification");

    // Direct late verification_passed(sha_A) is also rejected while headSha is sha_B
    await sendSubTask(world, "verification_passed", `${String(PR)}:sha_A`);
    expect(world.hub.getSubTask(SIM_IDS.wg1, 101)?.state).toBe("awaiting_verification");

    // Matching verification_passed(sha_B) advances and coexists with sha_A row
    await sendSubTask(world, "verification_passed", `${String(PR)}:sha_B`);
    expect(world.hub.getSubTask(SIM_IDS.wg1, 101)?.state).toBe("awaiting_merge");

    const verifyShas = readFacts(world)
      .filter((f) => f.fact_event === "verification_passed")
      .map((f) => f.commit_sha);
    expect(verifyShas).toEqual(["sha_A", "sha_B"]);
  }, RULES_WITH_MERGE_REWORK);
});

it("pr_merged 与迟到 ci_passed/ci_failed 在 sub_task 层直达与重放均强制匹配 headSha", async () => {
  await withWorld(async (world) => {
    await sendSubTask(world, "pr_merged", `${String(PR)}:sha_A`);
    await sendSubTask(world, "worker_completed", `${String(PR)}:sha_B`);
    expect(world.hub.getSubTask(SIM_IDS.wg1, 101)?.state).toBe("awaiting_ci");

    // Direct stale ci_passed / ci_failed for sha_A must not move sha_B out of awaiting_ci
    await sendSubTask(world, "ci_passed", `${String(PR)}:sha_A`);
    await sendSubTask(world, "ci_failed", `${String(PR)}:sha_A`);
    expect(world.hub.getSubTask(SIM_IDS.wg1, 101)?.state).toBe("awaiting_ci");

    await sendSubTask(world, "ci_passed", `${String(PR)}:sha_B`);
    await sendSubTask(world, "verification_passed", "verify:payload-sha", { commitSha: "sha_B" });
    expect(world.hub.getSubTask(SIM_IDS.wg1, 101)?.state).toBe("awaiting_merge");

    // Stale pr_merged(sha_A) neither replayed nor advances on direct delivery
    await sendSubTask(world, "pr_merged", `${String(PR)}:sha_A`);
    expect(world.hub.getSubTask(SIM_IDS.wg1, 101)?.state).toBe("awaiting_merge");

    // Matching pr_merged(sha_B) completes merge
    await sendSubTask(world, "pr_merged", `${String(PR)}:sha_B`);
    expect(world.hub.getSubTask(SIM_IDS.wg1, 101)?.state).toBe("merged");
  });
});

it("空 commit_sha 的提交相关事实（no-sha 或升级遗留行）不匹配任意 headSha，非提交事实 commit_sha 置空串且正常重放", async () => {
  await withWorld(async (world) => {
    world.hub.initSubTask({
      workGroupId: SIM_IDS.wg1,
      issueNumber: 102,
      projectId: SIM_IDS.projectId,
      initialState: "queued",
    });
    // Early acceptance_tests_staged arrives before scope_lock_acquired (headSha is null)
    await world.hub.handleEvent({
      eventId: "ev:261-noncommit-1",
      layer: "sub_task",
      triggerEvent: "acceptance_tests_staged",
      projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1,
      issueNumber: 102,
      subjectKey: "tests:round-1",
    });
    await world.hub.handleEvent({
      eventId: "ev:261-noncommit-2",
      layer: "sub_task",
      triggerEvent: "scope_lock_acquired",
      projectId: SIM_IDS.projectId,
      workGroupId: SIM_IDS.wg1,
      issueNumber: 102,
      subjectKey: "scope:lock-1",
    });
    expect(world.hub.getSubTask(SIM_IDS.wg1, 102)?.state).toBe("working");

    const nonCommitRows = readFacts(world).filter((f) => f.scope_key === `st:${SIM_IDS.wg1}:102`);
    expect(nonCommitRows.length).toBe(2);
    expect(nonCommitRows.every((f) => f.commit_sha === "")).toBe(true);

    // Seed a legacy upgraded ci_passed row with commit_sha = '' and send a no-sha ci_passed
    world.db
      .prepare(
        "INSERT INTO hub_known_facts (scope_key, fact_category, commit_sha, fact_event, subject_key, project_id, work_group_id, issue_number, payload_json, observed_at) VALUES (?, 'ci_result', '', 'ci_passed', '501:sha_legacy', ?, ?, 101, '{}', '2026-12-01T00:00:00.000Z')",
      )
      .run(`st:${SIM_IDS.wg1}:101`, SIM_IDS.projectId, SIM_IDS.wg1);

    await sendSubTask(world, "worker_completed", `${String(PR)}:sha_C`);
    expect(world.hub.getSubTask(SIM_IDS.wg1, 101)?.state).toBe("awaiting_ci");

    await sendSubTask(world, "ci_passed", `${String(PR)}:no-sha`);
    expect(world.hub.getSubTask(SIM_IDS.wg1, 101)?.state).toBe("awaiting_ci");
  });
});

it("recordAsKnownFact: false 按层生效，不被 work_group 同事件规则覆盖，且库里已有旧行也不会被重放", async () => {
  const subTaskNoRecordCi: readonly HubTransitionRule[] = DEFAULT_HUB_RULES.map((r) =>
    r.layer === "sub_task" && r.triggerEvent === "ci_passed"
      ? { ...r, recordAsKnownFact: false }
      : r,
  );
  await withWorld(async (world) => {
    await sendSubTask(world, "ci_passed", `${String(PR)}:sha_D`);
    expect(readFacts(world).filter((f) => f.fact_event === "ci_passed").length).toBe(0);

    // Even if a pre-existing row exists in hub_known_facts, recordAsKnownFact: false blocks replay
    world.db
      .prepare(
        "INSERT INTO hub_known_facts (scope_key, fact_category, commit_sha, fact_event, subject_key, project_id, work_group_id, issue_number, payload_json, observed_at) VALUES (?, 'ci_result', 'sha_D', 'ci_passed', '501:sha_D', ?, ?, 101, '{}', '2026-12-01T00:00:00.000Z')",
      )
      .run(`st:${SIM_IDS.wg1}:101`, SIM_IDS.projectId, SIM_IDS.wg1);

    await sendSubTask(world, "worker_completed", `${String(PR)}:sha_D`);
    expect(world.hub.getSubTask(SIM_IDS.wg1, 101)?.state).toBe("awaiting_ci");
  }, subTaskNoRecordCi);
});
