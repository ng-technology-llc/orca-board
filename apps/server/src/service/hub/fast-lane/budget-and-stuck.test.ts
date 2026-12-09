// #283 5a⑤：累计 token 超 budget_limit_tokens（token_budget_exceeded）时一步直进 stopped_for_owner、放锁、退役在跑角色，
// 重起工人与起诊断都是 0 次；卡死闹钟触发后严格按「第 1 阶换代重起工人 → 第 2 阶起诊断 → 第 3 阶 stopped_for_owner」逐阶推进。
// 「异家」由角色运行时按模型表挑（ADR 0020），中枢这层只看起的是诊断角色。
import { afterEach, describe, expect, it } from "vitest";
import { createSqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import { countScopeLockRows } from "../../../adapters/sqlite/sqlite-scope-lock-test-fixture.ts";
import { SIM_LIMITS } from "../hub-sim-driver.ts";
import { FastLaneSim, driveToWorking, fireBudgetExceeded } from "../sim/hub-sim-fast-lane.ts";

const sims: FastLaneSim[] = [];
afterEach(() => { while (sims.length > 0) sims.pop()?.close(); });

function recoveryActions(sim: FastLaneSim, fromSpawn: number, fromWake: number) {
  const spawns = sim.spawns.slice(fromSpawn);
  return {
    workerRestarts: spawns.filter((s) => s.role === "worker").length,
    diagnosticianStarts: spawns.filter((s) => s.role === "diagnostician").length
      + sim.wakes.slice(fromWake).filter((w) => w.targetRole === "diagnostician").length,
  };
}

describe("#283 5a⑤ 超预算直停", () => {
  it("#283 5a⑤ token_budget_exceeded 一步进 stopped_for_owner，放锁、组内槽位全退役，之后重起和诊断都是 0 次", async () => {
    const sim = new FastLaneSim({ openStore: createSqliteStoreBundle, budgetLimitTokens: 2_000_000 });
    sims.push(sim);
    await driveToWorking(sim);
    expect(countScopeLockRows(sim.dbFile, sim.requireWg()), "前提：快车道组开组时拿到了范围锁").toBeGreaterThan(0);
    const spawnMark = sim.spawns.length;
    const wakeMark = sim.wakes.length;

    await fireBudgetExceeded(sim);
    expect(sim.subTaskState()).toBe("stopped_for_owner");
    expect(sim.wgState()).toBe("stopped_for_owner");
    expect(countScopeLockRows(sim.dbFile, sim.requireWg())).toBe(0);
    const groupRoles = sim.repo.listRoles().filter((r) => r.workGroupId === sim.wg);
    expect(groupRoles.length).toBeGreaterThan(0);
    expect(groupRoles.every((r) => r.desiredState === "stopped"), "组内槽位应全部退役").toBe(true);

    await sim.advance(20, SIM_LIMITS.stuckAlarmMs);
    expect(recoveryActions(sim, spawnMark, wakeMark)).toEqual({ workerRestarts: 0, diagnosticianStarts: 0 });
    expect(sim.subTaskState()).toBe("stopped_for_owner");
    expect(sim.hub.listAlerts().some((a) => a.workGroupId === sim.wg && a.resolvedAt === null), "停下要有告警找交办人").toBe(true);
  });
});

describe("#283 5a⑤ 卡死三阶", () => {
  it("#283 5a⑤ 工人卡死：第 1 阶 stuck_restart 换代重起工人 → 第 2 阶起诊断 → 第 3 阶 stopped_for_owner，逐阶不跳", async () => {
    const sim = new FastLaneSim({ openStore: createSqliteStoreBundle });
    sims.push(sim);
    await driveToWorking(sim);
    const workerSlot = sim.slotKey("worker");
    const firstWorker = sim.hub.getRole(workerSlot)?.agentId ?? null;
    expect(firstWorker, "前提：工人槽位已有在跑的实例").not.toBeNull();
    const spawnMark = sim.spawns.length;
    const wakeMark = sim.wakes.length;

    const stages: string[] = [];
    let restartsAtDiag = -1;
    for (let i = 0; i < 40 && sim.subTaskState() !== "stopped_for_owner"; i += 1) {
      await sim.advance(1, SIM_LIMITS.stuckAlarmMs + 1_000);
      const acts = recoveryActions(sim, spawnMark, wakeMark);
      if (acts.workerRestarts > 0 && !stages.includes("restart")) stages.push("restart");
      if (acts.diagnosticianStarts > 0 && !stages.includes("diagnose")) { stages.push("diagnose"); restartsAtDiag = acts.workerRestarts; }
      if (sim.subTaskState() === "stopped_for_owner" && !stages.includes("stop")) stages.push("stop");
    }

    expect(stages).toEqual(["restart", "diagnose", "stop"]);
    expect(restartsAtDiag, "第 2 阶之前只重起过 1 次工人").toBe(1);
    const restart = sim.spawns.slice(spawnMark).find((s) => s.role === "worker");
    expect(restart?.spawnReason).toBe("stuck_restart");
    expect(restart?.agentId).not.toBe(firstWorker);
    expect(firstWorker !== null && sim.stops.includes(firstWorker), "旧工人实例应被停掉（换代，不是原地重用）").toBe(true);
    expect(sim.wgState()).toBe("stopped_for_owner");
    expect(countScopeLockRows(sim.dbFile, sim.requireWg())).toBe(0);
  });
});
