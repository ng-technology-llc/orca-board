// #259 验收预写：2④（并发满冷却、等旧实例停妥两类等待：不发 action_failed，到点落 1 条告警，释放后自动起，等太久走第 7 步）。
// 全程虚拟时钟，不靠真睡眠。测试假定：告警 kind 为 concurrency_wait_prolonged；第 7 步的入口是 alarm_fact_check_stuck 事件。
import { afterEach, describe, expect, it } from "vitest";
import { createOwnerRoleSpawnService } from "../../../owner-role-spawn-service.ts";
import { rotateRoleSlotGenerationInTx } from "../../hub-role-state.ts";
import {
  activeInstanceIdOf, alertsOfKind, aliveSlotTerminalCounts, eventsOf, retiringRows, runningInstancesOfHubSlots,
} from "./slot-world-queries-test-fixture.ts";
import { PROJECT_ID, SlotWorld, WORK_GROUP_ID } from "./slot-world.test.ts";

const STEP_MS = 45_000;
const worlds: SlotWorld[] = [];

afterEach(() => {
  while (worlds.length > 0) worlds.pop()?.close();
});

interface Waiting {
  readonly world: SlotWorld;
  readonly slotKey: string;
  readonly release: () => Promise<void>;
}

async function steps(world: SlotWorld, count: number, stepMs = STEP_MS): Promise<void> {
  for (let i = 0; i < count; i += 1) await world.advance(stepMs);
}

/** 并发满：同组 3 个工人名额被交办人起的角色占满，中枢槽位起不来。 */
async function concurrencyFull(): Promise<Waiting> {
  const world = new SlotWorld();
  worlds.push(world);
  world.seedWorkGroup();
  const spawnService = createOwnerRoleSpawnService(world.runtime);
  const occupied: string[] = [];
  for (const issueNumber of [191, 192, 193]) {
    const res = await spawnService.spawnRole({
      projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber, allowUnisolatedFallback: true,
    });
    if (!res.ok) throw new Error(`occupy_failed:${res.code}`);
    occupied.push(res.output.roleInstance.roleInstanceId);
  }
  const slotKey = world.addSlot("worker");
  await world.hub.start();
  return {
    world, slotKey,
    release: async () => {
      await spawnService.stopRole({ roleInstanceId: occupied[0] ?? "", reason: "owner_requested" });
    },
  };
}

/** 等旧实例停妥：验证槽位换代，旧实例停不掉。 */
async function oldInstanceNotStopped(): Promise<Waiting> {
  const world = new SlotWorld();
  worlds.push(world);
  world.seedWorkGroup();
  const slotKey = world.addSlot("verifier");
  await world.hub.start();
  world.failStop = true;
  world.rawHubStore.runSyncTx(() => {
    rotateRoleSlotGenerationInTx({
      hubStore: world.rawHubStore, roleSlotKey: slotKey, spawnReason: "fresh_generation",
      stopReason: "generation_replaced", nowIso: world.clock.now().toISOString(),
    });
  });
  await world.hub.drain();
  return { world, slotKey, release: () => { world.failStop = false; return Promise.resolve(); } };
}

const KINDS: readonly { readonly name: string; readonly setup: () => Promise<Waiting> }[] = [
  { name: "并发满连续冷却", setup: concurrencyFull },
  { name: "换代卡在旧实例 stop_completed = 0", setup: oldInstanceNotStopped },
];

describe.each(KINDS)("#259 2④ $name", ({ setup }) => {
  it("#259 2④ 连续等待超过 maxRetries + 5 轮：action_failed 事件数为 0，也不直跳 stopped_for_owner（槽位没被熔断）", async () => {
    const { world, slotKey } = await setup();
    await steps(world, (world.limits.maxActionRetries ?? 3) + 5 + 4);
    expect(eventsOf(world, "action_failed").length).toBe(0);
    expect(alertsOfKind(world, "concurrency_wait_prolonged").length, "没到告警阈值，不该有告警").toBe(0);
    const role = world.rawHubStore.getRole(slotKey);
    expect(role?.trippedReason).toBeNull();
    expect(role?.desiredState).toBe("running");
    expect(world.hub.getWorkGroup(WORK_GROUP_ID)?.state).not.toBe("halted");
  });

  it("#259 2④ 虚拟时钟跨过 concurrency_wait_warn_ms 后恰好落 1 条告警，之后继续等也不重复", async () => {
    const { world } = await setup();
    await steps(world, 12);
    expect(alertsOfKind(world, "concurrency_wait_prolonged").length).toBe(0);
    await steps(world, 5);
    expect(alertsOfKind(world, "concurrency_wait_prolonged").length).toBe(1);
    await steps(world, 6);
    expect(alertsOfKind(world, "concurrency_wait_prolonged").length, "去重：仍是 1 条").toBe(1);
    expect(eventsOf(world, "action_failed").length).toBe(0);
  });

  it("#259 2④ 名额释放或旧实例停妥后 drain() 自动起成 1 个实例", async () => {
    const { world, slotKey, release } = await setup();
    await steps(world, 14);
    await release();
    await steps(world, 3, 60_000);
    expect(world.rawHubStore.getRole(slotKey)?.agentId).not.toBeNull();
    expect(aliveSlotTerminalCounts(world).get(slotKey)).toBe(1);
    expect(runningInstancesOfHubSlots(world)).toBe(1);
    expect(activeInstanceIdOf(world, slotKey)).not.toBeNull();
    expect(retiringRows(world, slotKey).every((r) => r.stop_completed === 1)).toBe(true);
  });

  it("#259 2④ 持续不释放直到跨过卡死超时阈值：按第 7 步进入重起与诊断阶梯（alarm_fact_check_stuck 入口）", async () => {
    const { world } = await setup();
    await steps(world, 34, 50_000);
    const stuckBefore = eventsOf(world, "alarm_fact_check_stuck").length;
    expect(stuckBefore, "卡死阈值之前（约 30 分钟）不该进第 7 步").toBe(0);
    await steps(world, 20, 50_000);
    const stuckEvents = eventsOf(world, "alarm_fact_check_stuck").filter(
      (e) => e.workGroupId === WORK_GROUP_ID && e.issueNumber === 101,
    );
    expect(stuckEvents.length).toBeGreaterThanOrEqual(1);
  });
});
