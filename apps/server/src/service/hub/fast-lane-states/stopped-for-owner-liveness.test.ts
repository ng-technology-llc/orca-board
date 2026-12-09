// #266 3c②：内核夹具规则让卡死闹钟直接把快车道工作组迁入 stopped_for_owner 并写告警后，
// 活性不变式（含 INV3、INV6）违规数为 0；删掉告警则 INV6 必报错；不经熔断器把状态写成 halted 则 INV3 必报错。
// 「checkLivenessInvariants」用模拟环境现成的 assertAllInvariants / assertFinalLiveness（后者跑 INV3/INV4/INV6/INV7 全套）。
import { afterEach, describe, expect, it } from "vitest";
import type { HubSimWorld } from "../hub-sim-driver.ts";
import { SIM_IDS } from "../hub-sim-env.ts";
import {
  FL, FL_WORKER_SLOT, createFastLaneStatesWorld, unresolvedAlertCount,
} from "../sim/hub-sim-fast-lane-states.ts";

const worlds: HubSimWorld[] = [];

afterEach(() => {
  while (worlds.length > 0) worlds.pop()?.close();
});

function invariantErrorOf(check: () => void): string | null {
  try {
    check();
    return null;
  } catch (err: unknown) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** 工人忙着不动、挂上卡死闹钟，虚拟时钟越过闹钟时限：事实核查判卡死，夹具规则把工作组直接迁入 stopped_for_owner。 */
async function fireStuckAlarmIntoStoppedForOwner(): Promise<HubSimWorld> {
  const world = createFastLaneStatesWorld();
  worlds.push(world);
  await world.hub.start();
  const worker = world.terminals.get(FL.worker);
  if (worker !== undefined) { worker.status = "working"; worker.busy = true; }
  world.hub.armTaskAlarm({
    alarmKey: "alarm:fl266:stuck", projectId: SIM_IDS.projectId,
    workGroupId: FL.wg, issueNumber: FL.issue, roleSlotKey: FL_WORKER_SLOT,
  });
  expect(unresolvedAlertCount(world, FL.wg), "进终态前该组没有告警").toBe(0);
  await world.advanceClockAndRunTimers(31_000);
  await world.advanceClockAndRunTimers(1_000);
  await world.hub.drain();
  expect(world.hub.getWorkGroup(FL.wg)?.state, "闹钟触发后工作组应直接迁入 stopped_for_owner").toBe("stopped_for_owner");
  expect(
    world.repo.listAllAlarms().some((a) => a.alarmKey === "alarm:fl266:stuck" && a.firedAt !== null),
    "卡死闹钟应已触发",
  ).toBe(true);
  return world;
}

describe("#266 3c② 闹钟直接迁入 stopped_for_owner 后的活性不变式", () => {
  it("#266 3c② 迁入 stopped_for_owner 并写告警后，活性不变式（含 INV3、INV6）违规数为 0", async () => {
    const world = await fireStuckAlarmIntoStoppedForOwner();
    expect(unresolvedAlertCount(world, FL.wg), "进 stopped_for_owner 同时应落库至少 1 条该组告警").toBeGreaterThanOrEqual(1);
    expect(invariantErrorOf(() => { world.assertAllInvariants(); })).toBeNull();
    expect(invariantErrorOf(() => { world.assertFinalLiveness(); })).toBeNull();
    expect(world.violations).toEqual([]);
  });

  it("#266 3c② 删掉该组告警记录后，INV6 必报错", async () => {
    const world = await fireStuckAlarmIntoStoppedForOwner();
    expect(unresolvedAlertCount(world, FL.wg), "前提：进终态时写了告警").toBeGreaterThanOrEqual(1);
    world.db.prepare("DELETE FROM hub_alerts WHERE work_group_id = ?").run(FL.wg);
    expect(unresolvedAlertCount(world, FL.wg)).toBe(0);
    const error = invariantErrorOf(() => { world.assertFinalLiveness(); });
    expect(error, "缺持久化告警的非熔断终态不能算闹钟已处理").not.toBeNull();
    expect(error ?? "").toMatch(/INV6/u);
  });

  it("#266 3c② 不经熔断器把工作组写成 halted，INV3 必报错", async () => {
    const world = await fireStuckAlarmIntoStoppedForOwner();
    const wg = world.repo.getWorkGroup(FL.wg);
    if (wg === null) throw new Error("fast_track work group missing");
    world.stateWriter.updateWorkGroup({
      ...wg, state: "halted", preHaltState: "executing", haltedReason: null, updatedAt: world.clock.now().toISOString(),
    });
    expect(world.repo.listRoles().filter((r) => r.workGroupId === FL.wg && r.trippedReason !== null)).toEqual([]);
    const error = invariantErrorOf(() => { world.assertFinalLiveness(); });
    expect(error, "没有熔断角色的 halted 必须被 INV3 抓到").not.toBeNull();
    expect(error ?? "").toMatch(/INV3/u);
  });
});
