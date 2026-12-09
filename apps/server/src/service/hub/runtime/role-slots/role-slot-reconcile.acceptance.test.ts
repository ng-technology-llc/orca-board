// #259 验收预写：2①（对齐只清未匹配的带槽位标签终端）与 2②（写回 agent_id 同事务挂闹钟）。
// 全程用假 herdr + 虚拟时钟 + 被杀点注入，不碰真的 herdr-core 会话。
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { createOwnerRoleSpawnService } from "../../../owner-role-spawn-service.ts";
import { INSTANCE_LABEL, SLOT_LABEL, makeForeignDir } from "./fake-herdr-test-fixture.ts";
import {
  aliveSlotTerminalCounts, aliveSlotTerminals, armedAlarmCount, hubConcurrencyOccupancy,
  runningInstancesOfHubSlots, slotTerminalsMissingBacking,
} from "./slot-world-queries-test-fixture.ts";
import { PROJECT_ID, SlotWorld, WORK_GROUP_ID, type KillSite } from "./slot-world.test.ts";

const worlds: SlotWorld[] = [];

afterEach(() => {
  while (worlds.length > 0) worlds.pop()?.close();
});

function newWorld(): SlotWorld {
  const world = new SlotWorld();
  worlds.push(world);
  world.seedWorkGroup();
  return world;
}

interface MixedScenario {
  readonly world: SlotWorld;
  readonly orcaRunAddress: string;
  readonly orcaRunDir: ReturnType<typeof makeForeignDir>;
  readonly ownerAddress: string;
  readonly keptSlotKey: string;
  readonly keptAgentId: string | null;
  readonly victimSlotKey: string;
  readonly killed: boolean;
}

async function runMixedScenario(site: KillSite): Promise<MixedScenario> {
  const world = newWorld();
  const orcaRunDir = makeForeignDir(world.root, "orca-run");
  const orcaRun = world.herdr.addTerminal({ "orca.managed": "1" }, orcaRunDir.dir);
  const owner = await createOwnerRoleSpawnService(world.runtime).spawnRole({
    projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 190, allowUnisolatedFallback: true,
  });
  if (!owner.ok) throw new Error(`owner_spawn_failed:${owner.code}`);
  const ownerAddress = world.herdr.alive().find((t) => t.labels[INSTANCE_LABEL] === owner.output.roleInstance.roleInstanceId)?.address ?? "";
  const keptSlotKey = world.addSlot("auditor");
  await world.hub.start();
  const keptAgentId = world.rawHubStore.getRole(keptSlotKey)?.agentId ?? null;
  const victimSlotKey = world.addSlot("diagnostician");
  world.armKill(site);
  const killed = await world.runUntilKilled(() => world.hub.drain());
  return { world, orcaRunAddress: orcaRun.address, orcaRunDir, ownerAddress, keptSlotKey, keptAgentId, victimSlotKey, killed };
}

describe("#259 2① 对齐只清未匹配的槽位终端，不碰 orca run 与交办人起的角色", () => {
  it.each<{ readonly label: string; readonly site: KillSite }>([
    { label: "runTerminal 后、registerSpawnCredentials 前", site: "before_credentials" },
    { label: "写凭证后、upsertRoleInstance 前", site: "before_instance_row" },
    { label: "写实例表后、更新 hub_roles 前", site: "after_respawn_return" },
  ])("#259 2① 注入点「$label」杀进程重启对齐一轮后，计数全部成立", async ({ site }) => {
    const s = await runMixedScenario(site);
    expect(s.killed, "注入点没被走到，场景没造出来").toBe(true);
    s.world.restart();
    await s.world.hub.start();
    await s.world.advance(60_000);

    const alive = s.world.herdr.alive();
    expect(alive.some((t) => t.address === s.orcaRunAddress), "orca run 终端必须原样活着").toBe(true);
    expect(alive.some((t) => t.address === s.ownerAddress), "交办人起的角色终端必须原样活着").toBe(true);
    expect(readFileSync(s.orcaRunDir.marker, "utf8")).toBe(s.orcaRunDir.content);
    expect(s.world.herdr.interrupted).not.toContain(s.orcaRunAddress);
    expect(s.world.herdr.interrupted).not.toContain(s.ownerAddress);
    expect(s.ownerAddress).not.toBe("");

    expect([...aliveSlotTerminalCounts(s.world).values()].every((n) => n <= 1), "每个槽位的存活槽位终端数应 <= 1").toBe(true);
    expect(hubConcurrencyOccupancy(s.world), "中枢并发占用数 = 带槽位标签的存活终端数").toBe(aliveSlotTerminals(s.world).length);
    expect(runningInstancesOfHubSlots(s.world), "槽位实例的 running 记录数 = 带槽位标签的存活终端数").toBe(aliveSlotTerminals(s.world).length);
    expect(slotTerminalsMissingBacking(s.world), "缺有效凭证或缺 running 实例记录的槽位终端应为 0").toBe(0);
  });

  it("#259 2① 三者都对得上的槽位终端对齐后原样保留（同一个终端、同一个 agent）", async () => {
    const s = await runMixedScenario("before_credentials");
    s.world.restart();
    await s.world.hub.start();
    const kept = s.world.rawHubStore.getRole(s.keptSlotKey);
    expect(kept?.agentId).toBe(s.keptAgentId);
    expect(aliveSlotTerminals(s.world).some((t) => s.world.herdr.agentIdOf(t) === s.keptAgentId)).toBe(true);
  });

  it("#259 2① 交办人起的角色终端不带 orca.role_slot_key，中枢起的槽位终端带", async () => {
    const world = newWorld();
    const owner = await createOwnerRoleSpawnService(world.runtime).spawnRole({
      projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 190, allowUnisolatedFallback: true,
    });
    const slotKey = world.addSlot("auditor");
    await world.hub.start();
    expect(owner.ok).toBe(true);
    const labelled = aliveSlotTerminals(world);
    expect(labelled.map((t) => t.labels[SLOT_LABEL])).toEqual([slotKey]);
    const managed = world.herdr.alive().filter((t) => t.labels["orca.managed"] === "1");
    expect(managed.length).toBe(2);
  });
});

describe("#259 2② 存活槽位写回 agent_id 后立刻杀进程，active 卡死闹钟恒为 1", () => {
  it("#259 2② 写回 agent_id 的事务一提交就杀进程：库里该槽位已有且只有 1 条 active 闹钟，重启对齐后仍是 1", async () => {
    const world = newWorld();
    const slotKey = world.addSlot("worker");
    world.armKill("after_role_write_commit");
    const killed = await world.runUntilKilled(() => world.hub.start());
    expect(killed, "写回 agent_id 的提交点没被走到").toBe(true);

    world.restart();
    expect(world.rawHubStore.getRole(slotKey)?.agentId, "被杀前 agent_id 应已写回").not.toBeNull();
    expect(armedAlarmCount(world, slotKey), "刚被杀完、还没重启对齐时库里就应已有 1 条闹钟").toBe(1);

    await world.hub.start();
    await world.advance(60_000);
    expect(armedAlarmCount(world, slotKey), "重启对齐后仍恰好 1 条").toBe(1);
  });
});
