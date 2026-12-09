// #283 5a⑧（第 10 条）：小工单在 merging 时投放卡死闹钟、token_budget_exceeded、升级类事件，
// 小工单 / 工作组状态、范围锁、desired_action 都不变（PUT 在飞时不许被抢走状态）。
// 让小工单停在 merging：合入口先回一次 502（瞬时），重试排在未来，测试期间不拨时钟。
import { afterEach, describe, expect, it } from "vitest";
import { createSqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import type { HubTriggerEvent } from "@orca-board/contract";
import { countScopeLockRows } from "../../../adapters/sqlite/sqlite-scope-lock-test-fixture.ts";
import { SIM_IDS } from "../hub-sim-env.ts";
import {
  FAKE_PR_NUMBER, FL283, FastLaneSim, decideMerge, driveToAwaitingOwnerApproval, fireBudgetExceeded,
} from "../sim/hub-sim-fast-lane.ts";

const sims: FastLaneSim[] = [];
afterEach(() => { while (sims.length > 0) sims.pop()?.close(); });

interface Frozen { readonly st: string; readonly wg: string; readonly locks: number; readonly action: string | null }

function freeze(sim: FastLaneSim): Frozen {
  const st = sim.hub.getSubTask(sim.requireWg(), FL283.issue);
  return { st: st?.state ?? "missing", wg: sim.wgState(), locks: countScopeLockRows(sim.dbFile, sim.requireWg()), action: st?.desiredAction ?? null };
}

async function heldInMerging(): Promise<{ readonly sim: FastLaneSim; readonly before: Frozen }> {
  const sim = new FastLaneSim({ openStore: createSqliteStoreBundle, maxMergeTransientRetries: 5 });
  sims.push(sim);
  await driveToAwaitingOwnerApproval(sim);
  sim.mergeScript = () => ({ kind: "transient", reason: "github_http_502", status: 502, retryAfterSeconds: null });
  expect((await decideMerge(sim, "approve")).accepted).toBe(true);
  await sim.settle();
  const before = freeze(sim);
  expect(before.st, "前提：小工单停在 merging").toBe("merging");
  expect(before.action).toBe("execute_rebase_merge");
  expect(before.locks).toBeGreaterThan(0);
  return { sim, before };
}

async function inject(sim: FastLaneSim, triggerEvent: HubTriggerEvent, payload: Readonly<Record<string, unknown>>, tag: string): Promise<void> {
  for (const layer of ["sub_task", "work_group"] as const) {
    await sim.hub.handleEvent({
      eventId: `shield:${tag}:${layer}`, triggerEvent, projectId: SIM_IDS.projectId, workGroupId: sim.requireWg(),
      issueNumber: FL283.issue, layer, subjectKey: `shield:${tag}:${layer}`, payload,
    });
  }
  await sim.settle();
}

describe("#283 5a⑧ merging 不被抢走", () => {
  it("#283 5a⑧ 卡死闹钟事件 → 状态、范围锁、desired_action 都不变", async () => {
    const { sim, before } = await heldInMerging();
    await inject(sim, "alarm_fact_check_stuck", { stuckRoleSlotKey: sim.slotKey("worker") }, "stuck");
    expect(freeze(sim)).toEqual(before);
  });

  it("#283 5a⑧ token_budget_exceeded → 状态、范围锁、desired_action 都不变", async () => {
    const { sim, before } = await heldInMerging();
    await fireBudgetExceeded(sim, "shield");
    expect(freeze(sim)).toEqual(before);
  });

  it("#283 5a⑧ 升级类事件（越界挡下、CI 失败、验收打回）→ 状态、范围锁、desired_action 都不变", async () => {
    const { sim, before } = await heldInMerging();
    await inject(sim, "merge_gate_blocked", { commitSha: sim.headSha, prNumber: FAKE_PR_NUMBER, reason: "scope_violation" }, "blocked");
    await inject(sim, "ci_failed", { headSha: sim.headSha, prNumber: FAKE_PR_NUMBER }, "ci-failed");
    await inject(sim, "verification_rejected", { commitSha: sim.headSha }, "rejected");
    expect(freeze(sim)).toEqual(before);
  });

  it("#283 5a⑧ 对照：拨动时钟后重试照常往下走，最终离开 merging", async () => {
    const { sim } = await heldInMerging();
    sim.mergeScript = (input) => { sim.pull.merged = true; return { kind: "merged", mergedSha: input.expectedHeadSha }; };
    await sim.advance(20, 60_000, () => sim.subTaskState() !== "merging");
    expect(sim.subTaskState()).toBe("merged");
  });
});
