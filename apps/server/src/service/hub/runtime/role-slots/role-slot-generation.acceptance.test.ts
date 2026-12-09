// #259 验收预写：2③（换代时旧实例没停妥不起新实例、停妥后不带旧摘要）与范围里的「换代同事务退役」。
// 测试假定（见提交说明）：换代入口是 hub-role-state.ts 导出的 rotateRoleSlotGenerationInTx，在一个同步事务里调用。
import { afterEach, describe, expect, it } from "vitest";
import { rotateRoleSlotGenerationInTx } from "../../hub-role-state.ts";
import { activeInstanceIdOf, retiringRows } from "./slot-world-queries-test-fixture.ts";
import { SlotWorld } from "./slot-world.test.ts";

const worlds: SlotWorld[] = [];

afterEach(() => {
  while (worlds.length > 0) worlds.pop()?.close();
});

async function startVerifierSlot(): Promise<{ readonly world: SlotWorld; readonly slotKey: string; readonly oldId: string; readonly oldAgentId: string }> {
  const world = new SlotWorld();
  worlds.push(world);
  world.seedWorkGroup();
  const slotKey = world.addSlot("verifier");
  await world.hub.start();
  const oldId = activeInstanceIdOf(world, slotKey);
  const oldAgentId = world.rawHubStore.getRole(slotKey)?.agentId ?? null;
  if (oldId === null || oldAgentId === null) throw new Error("slot_not_started");
  return { world, slotKey, oldId, oldAgentId };
}

function rotate(world: SlotWorld, slotKey: string, spawnReason: "fresh_generation" | "stuck_restart"): void {
  world.rawHubStore.runSyncTx(() => {
    rotateRoleSlotGenerationInTx({
      hubStore: world.rawHubStore, roleSlotKey: slotKey, spawnReason, stopReason: "generation_replaced",
      nowIso: world.clock.now().toISOString(),
    });
  });
}

describe("#259 范围 换代与退役分离：同一个同步事务里旧实例进退役表、槽位清空并换代", () => {
  it("#259 范围 换代事务提交后：退役表有旧实例（stop_completed = 0），槽位 agent_id 清空、代数 +1、写明新的 spawn_reason", async () => {
    const { world, slotKey, oldId, oldAgentId } = await startVerifierSlot();
    const before = world.rawHubStore.getRole(slotKey);
    world.failStop = true;
    rotate(world, slotKey, "fresh_generation");

    const rows = retiringRows(world, slotKey);
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({ role_instance_id: oldId, agent_id: oldAgentId, role_slot_key: slotKey, stop_completed: 0 });
    const after = world.rawHubStore.getRole(slotKey);
    expect(after).toMatchObject({ agentId: null, terminalId: null, confirmedState: "stopped", desiredState: "running", spawnReason: "fresh_generation" });
    expect(after?.instanceGeneration).toBe((before?.instanceGeneration ?? 0) + 1);
  });
});

describe("#259 2③ 旧实例没停妥不起新实例，停妥后新实例不带旧摘要", () => {
  it("#259 2③ 旧实例 stop_completed = 0 期间触发换代：新的起终端调用次数为 0", async () => {
    const { world, slotKey } = await startVerifierSlot();
    const runsBefore = world.herdr.runCalls.length;
    const respawnsBefore = world.respawnCalls.length;
    world.failStop = true;
    rotate(world, slotKey, "fresh_generation");

    await world.hub.drain();
    for (let i = 0; i < 4; i += 1) await world.advance(30_000);
    expect(retiringRows(world, slotKey).every((r) => r.stop_completed === 0)).toBe(true);
    expect(world.herdr.runCalls.length, "旧实例没停妥，不许起新终端").toBe(runsBefore);
    expect(world.respawnCalls.length, "旧实例没停妥，不许调起角色").toBe(respawnsBefore);
  });

  it("#259 2③ 旧实例停妥后：新实例 role_instance_id 与旧的不同、spawn_reason = fresh_generation、注入旧摘要次数为 0", async () => {
    const { world, slotKey, oldId } = await startVerifierSlot();
    const sendsBefore = world.herdr.sendCalls.length;
    world.failStop = true;
    rotate(world, slotKey, "fresh_generation");
    await world.hub.drain();

    world.failStop = false;
    for (let i = 0; i < 4; i += 1) await world.advance(30_000);
    const newId = activeInstanceIdOf(world, slotKey);
    expect(newId).not.toBeNull();
    expect(newId).not.toBe(oldId);
    expect(world.rawHubStore.getRole(slotKey)?.spawnReason).toBe("fresh_generation");
    expect(retiringRows(world, slotKey).every((r) => r.stop_completed === 1)).toBe(true);
    expect(world.herdr.sendCalls.length - sendsBefore, "fresh_generation 不拼任何旧实例的摘要").toBe(0);
  });

  it("#259 2③ 对照：stuck_restart 换代才带接上用摘要（注入 1 次）", async () => {
    const { world, slotKey, oldId } = await startVerifierSlot();
    const sendsBefore = world.herdr.sendCalls.length;
    rotate(world, slotKey, "stuck_restart");
    for (let i = 0; i < 4; i += 1) await world.advance(30_000);
    expect(activeInstanceIdOf(world, slotKey)).not.toBe(oldId);
    expect(world.rawHubStore.getRole(slotKey)?.spawnReason).toBe("stuck_restart");
    expect(world.herdr.sendCalls.length - sendsBefore).toBe(1);
  });
});
