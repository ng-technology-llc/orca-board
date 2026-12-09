// #283 5a⑩（第 18 条）：按 SUB_TASK_STATES 逐个枚举除终态和 merging 外的每个状态投一次超预算，
// 都一步进 stopped_for_owner 并放锁，重起和诊断次数 0。
import { afterEach, describe, expect, it } from "vitest";
import { createSqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import { countScopeLockRows } from "../../../adapters/sqlite/sqlite-scope-lock-test-fixture.ts";
import { SIM_LIMITS } from "../hub-sim-driver.ts";
import { FastLaneSim, NON_TERMINAL_NON_MERGING, fireBudgetExceeded, seedSubTaskAt } from "../sim/hub-sim-fast-lane.ts";

const sims: FastLaneSim[] = [];
afterEach(() => { while (sims.length > 0) sims.pop()?.close(); });

describe("#283 5a⑩ 任意非终态超预算一步停下", () => {
  it.each(NON_TERMINAL_NON_MERGING)("#283 5a⑩ 小工单在 %s 时超预算 → stopped_for_owner、放锁，之后重起 0 次、诊断 0 次", async (state) => {
    const sim = new FastLaneSim({ openStore: createSqliteStoreBundle, budgetLimitTokens: 2_000_000 });
    sims.push(sim);
    await seedSubTaskAt(sim, state, "fast_track");
    expect(sim.subTaskState(), "前提").toBe(state);
    const spawnMark = sim.spawns.length;
    const wakeMark = sim.wakes.length;

    await fireBudgetExceeded(sim, state);
    expect(sim.subTaskState()).toBe("stopped_for_owner");
    expect(sim.wgState()).toBe("stopped_for_owner");
    expect(countScopeLockRows(sim.dbFile, sim.requireWg())).toBe(0);
    expect(sim.events("token_budget_exceeded").filter((e) => e.status === "processed").length).toBeGreaterThanOrEqual(1);

    await sim.advance(10, SIM_LIMITS.stuckAlarmMs);
    const later = sim.spawns.slice(spawnMark);
    expect(later.filter((s) => s.role === "worker"), "重起工人次数").toHaveLength(0);
    expect(later.filter((s) => s.role === "diagnostician"), "起诊断次数").toHaveLength(0);
    expect(sim.wakes.slice(wakeMark).filter((w) => w.targetRole === "diagnostician" || w.targetRole === "worker")).toHaveLength(0);
    expect(sim.subTaskState()).toBe("stopped_for_owner");
  });
});
