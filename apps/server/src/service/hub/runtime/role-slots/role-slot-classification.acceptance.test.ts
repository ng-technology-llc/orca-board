// #259 验收预写：2⑤（只装一家 AI 照跑并提醒，真配置错才算 permanent_failure）与起角色返回分类。
// 测试假定：HubRoleRuntimePort.respawnLostRole 的返回带 kind 字段，取值含 deferred_concurrency / transient_error / permanent_failure。
// 「迁入 stopped_for_owner」这一状态在本单的代码库里还不存在（由后续小单引入），本单只验到：分类为 permanent_failure 且不再重试。
import { afterEach, describe, expect, it } from "vitest";
import { createOwnerRoleSpawnService } from "../../../owner-role-spawn-service.ts";
import { aliveSlotTerminalCounts, eventsOf } from "./slot-world-queries-test-fixture.ts";
import { PROJECT_ID, SlotWorld, WORK_GROUP_ID } from "./slot-world.test.ts";

const SINGLE_PROVIDER = '[providers.claude_code]\nenabled = false\n';
const AGY_NEON = '[[models]]\nrole = "worker"\nprovider = "agy"\nmodel = "Gemini 4 Neon (High)"\n';
const AGY_CARBON_VERIFIER = '[[models]]\nrole = "verifier"\nprovider = "agy"\nmodel = "Gemini 4 Carbon (High)"\n';
const AGY_NEON_VERIFIER = '[[models]]\nrole = "verifier"\nprovider = "agy"\nmodel = "Gemini 4 Neon (High)"\n';

const worlds: SlotWorld[] = [];

afterEach(() => {
  while (worlds.length > 0) worlds.pop()?.close();
});

async function runVerifierSlot(toml: string): Promise<{ readonly world: SlotWorld; readonly slotKey: string }> {
  const world = new SlotWorld({ toml });
  worlds.push(world);
  world.seedWorkGroup();
  const slotKey = world.addSlot("verifier");
  await world.hub.start();
  for (let i = 0; i < 6; i += 1) await world.advance(60_000);
  return { world, slotKey };
}

function singleProviderAlerts(world: SlotWorld): number {
  return world.store.hub.listHubAlerts().filter((a) => a.kind === "single_provider_fallback").length;
}

describe("#259 2⑤ 只装一家 AI：退到同家别的模型照跑并提醒，不算 permanent_failure", () => {
  it("#259 2⑤ 只装一家且查人与被查配成同家不同模型：起角色成功、落 single_provider_fallback 告警、permanent_failure 次数为 0", async () => {
    const { world, slotKey } = await runVerifierSlot(`${SINGLE_PROVIDER}${AGY_NEON}${AGY_CARBON_VERIFIER}`);
    expect(world.outcomes.filter((o) => o === "permanent_failure").length).toBe(0);
    expect(aliveSlotTerminalCounts(world).get(slotKey), "槽位应已正常起来").toBe(1);
    expect(world.rawHubStore.getRole(slotKey)?.agentId).not.toBeNull();
    expect(singleProviderAlerts(world)).toBeGreaterThanOrEqual(1);
  });

  it("#259 2⑤ 装了两家可用 AI 却配成同家：判 permanent_failure（只判 1 次、不再退避重试）", async () => {
    const { world, slotKey } = await runVerifierSlot(`${AGY_NEON}${AGY_CARBON_VERIFIER}`);
    expect(world.outcomes.filter((o) => o === "permanent_failure").length).toBe(1);
    expect(world.respawnCalls.length, "确定性失败不再重试").toBe(1);
    expect(aliveSlotTerminalCounts(world).get(slotKey) ?? 0).toBe(0);
    expect(singleProviderAlerts(world)).toBe(0);
  });

  it("#259 2⑤ 只装一家却配成同一模型：判 permanent_failure（只判 1 次、不再退避重试）", async () => {
    const { world, slotKey } = await runVerifierSlot(`${SINGLE_PROVIDER}${AGY_NEON}${AGY_NEON_VERIFIER}`);
    expect(world.outcomes.filter((o) => o === "permanent_failure").length).toBe(1);
    expect(world.respawnCalls.length, "确定性失败不再重试").toBe(1);
    expect(aliveSlotTerminalCounts(world).get(slotKey) ?? 0).toBe(0);
  });
});

describe("#259 范围 起角色返回分类", () => {
  it("#259 范围 通信类失败归 transient_error：累加重试、到 maxRetries 恰好发 1 条 action_failed", async () => {
    const world = new SlotWorld();
    worlds.push(world);
    world.seedWorkGroup();
    const slotKey = world.addSlot("verifier");
    world.herdr.failRun = true;
    await world.hub.start();
    for (let i = 0; i < 8; i += 1) await world.advance(60_000);
    expect(world.outcomes.filter((o) => o === "transient_error").length).toBe(world.limits.maxActionRetries ?? 3);
    expect(world.rawHubStore.getRole(slotKey)?.actionRetryCount).toBe(world.limits.maxActionRetries ?? 3);
    expect(eventsOf(world, "action_failed").length).toBe(1);
  });

  it("#259 范围 撞并发上限归 deferred_concurrency：不累加重试、不发 action_failed", async () => {
    const world = new SlotWorld();
    worlds.push(world);
    world.seedWorkGroup();
    const occupied = await createOwnerRoleSpawnService(world.runtime).spawnRole({
      projectId: PROJECT_ID, role: "verifier", workGroupId: WORK_GROUP_ID, issueNumber: 101, allowUnisolatedFallback: true,
    });
    const slotKey = world.addSlot("verifier", 101);
    await world.hub.start();
    for (let i = 0; i < 8; i += 1) await world.advance(30_000);
    expect(occupied.ok).toBe(true);
    expect(world.outcomes).toContain("deferred_concurrency");
    expect(world.rawHubStore.getRole(slotKey)?.actionRetryCount, "撞并发上限不累加重试次数").toBe(0);
    expect(eventsOf(world, "action_failed").length).toBe(0);
  });
});
