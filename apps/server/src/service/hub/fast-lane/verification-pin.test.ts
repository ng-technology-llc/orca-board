// #283 5a⑥（第 7 条）：中枢起第二轮验收时，把当时的 headSha 钉进叫醒载荷；
// verification_completed 报的 commitSha 跟它不等 → 拒收、状态不变；相等才往下走。
import { afterEach, describe, expect, it } from "vitest";
import { createSqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import { fakeSha } from "../../front-gate/merge-gate/merge-gate-fake-shapes-test-fixture.ts";
import { FastLaneSim, driveToAwaitingVerification, verify } from "../sim/hub-sim-fast-lane.ts";

const sims: FastLaneSim[] = [];
afterEach(() => { while (sims.length > 0) sims.pop()?.close(); });

/** 发给验收槽位的叫醒（已派送的批次 + 收件箱里还没送的），只看载荷。 */
function verifierWakePayloads(sim: FastLaneSim): readonly string[] {
  const slot = sim.slotKey("verifier");
  const dispatched = sim.wakes.filter((w) => w.roleSlotKey === slot).flatMap((w) => w.messages.map((m) => JSON.stringify(m.payload)));
  const pending = sim.hub.listPendingInboxForSlot(slot).map((m) => JSON.stringify(m.payload));
  return [...dispatched, ...pending];
}

describe("#283 5a⑥ 第二轮验收钉死提交哈希", () => {
  it("#283 5a⑥ ci_passed 叫醒第二轮验收的载荷里带着当时的 headSha", async () => {
    const sim = new FastLaneSim({ openStore: createSqliteStoreBundle });
    sims.push(sim);
    await driveToAwaitingVerification(sim);
    // 第一轮写测试时还没有 headSha，带这个哈希的只能是 ci_passed 之后第二轮的叫醒。
    const payloads = verifierWakePayloads(sim);
    expect(payloads.some((p) => p.includes(sim.headSha)), `叫醒载荷应含 ${sim.headSha}，实际 ${JSON.stringify(payloads)}`).toBe(true);
  });

  it("#283 5a⑥ verification_completed 的 commitSha 跟钉死的不等 → 拒收，状态仍是 awaiting_verification", async () => {
    const sim = new FastLaneSim({ openStore: createSqliteStoreBundle });
    sims.push(sim);
    await driveToAwaitingVerification(sim);
    for (const verdict of ["passed", "rejected"] as const) {
      const res = await verify(sim, verdict, fakeSha(`other-commit-${verdict}`));
      await sim.settle();
      expect(res.accepted, `${verdict} 带错哈希应被拒`).toBe(false);
      expect(sim.subTaskState()).toBe("awaiting_verification");
    }
    expect(sim.events("verification_passed")).toHaveLength(0);
    expect(sim.events("verification_rejected")).toHaveLength(0);
  });

  it("#283 5a⑥ 对照：commitSha 等于钉死的哈希才被接受、离开 awaiting_verification", async () => {
    const sim = new FastLaneSim({ openStore: createSqliteStoreBundle });
    sims.push(sim);
    await driveToAwaitingVerification(sim);
    const res = await verify(sim, "passed");
    await sim.settle();
    expect(res.accepted).toBe(true);
    expect(sim.subTaskState()).not.toBe("awaiting_verification");
  });
});
