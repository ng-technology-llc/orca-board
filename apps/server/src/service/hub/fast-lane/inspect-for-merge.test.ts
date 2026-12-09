// #283 5a⑦（第 9 条）：inspect_for_merge 瞬时读失败连续超过 max_inspect_transient_retries 次 → merge_failed 进 stopped_for_owner 并放锁；
// 确定性不通过必发 merge_gate_blocked 离开 awaiting_merge：越出冻结范围 / 碰受保护路径 / 超文件数直接 escalated，其余计入打回计数。
// 滞留 awaiting_merge 数为 0。
import { afterEach, describe, expect, it } from "vitest";
import { createSqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import { countScopeLockRows } from "../../../adapters/sqlite/sqlite-scope-lock-test-fixture.ts";
import { jsonResponse } from "../../front-gate/merge-gate/merge-gate-fake-shapes-test-fixture.ts";
import { useCommitChain } from "../../front-gate/merge-gate/merge-gate-scenario-test-fixture.ts";
import {
  FastLaneSim, SEALED_TEST_PATH, completeWork, driveThroughVerification, driveToAwaitingVerification, passCi, verify,
} from "../sim/hub-sim-fast-lane.ts";

const sims: FastLaneSim[] = [];
afterEach(() => { while (sims.length > 0) sims.pop()?.close(); });

const MAX_INSPECT_RETRIES = 3;

function newSim(): FastLaneSim {
  const sim = new FastLaneSim({ openStore: createSqliteStoreBundle, maxInspectTransientRetries: MAX_INSPECT_RETRIES });
  sims.push(sim);
  return sim;
}

/** 封存的验收测试在 PR 提交树上被改了 1 个字节（CI 照样绿，只有合入门能发现）。 */
function tamperSealedTest(sim: FastLaneSim): void {
  const { state } = sim.scenario;
  state.treeFiles = state.treeFiles.map((f) => (f.path === SEALED_TEST_PATH ? { ...f, content: `${f.content} ` } : f));
}

/** PR 多改一个文件（同时进 PR 文件、compare 和提交树）。 */
function addChangedFile(sim: FastLaneSim, path: string): void {
  const { state } = sim.scenario;
  state.treeFiles.push({ path, mode: "100644", content: `// ${path}\n` });
  state.prFiles = [...state.prFiles, { filename: path, status: "added" }];
  state.compareFiles = [...state.compareFiles, { filename: path, status: "added" }];
}

async function runInspectWith(mutate: (sim: FastLaneSim) => void): Promise<FastLaneSim> {
  const sim = newSim();
  await driveToAwaitingVerification(sim);
  mutate(sim);
  expect((await verify(sim, "passed")).accepted).toBe(true);
  await sim.settle();
  await sim.advance(20, 60_000, () => sim.subTaskState() !== "awaiting_merge");
  return sim;
}

describe("#283 5a⑦ inspect_for_merge 有界重试", () => {
  it("#283 5a⑦ 读 GitHub 一直 502：重试超过 max_inspect_transient_retries 后 merge_failed 进 stopped_for_owner、放锁", async () => {
    const sim = await runInspectWith((s) => { s.githubCalls.length = 0; s.githubFault = () => jsonResponse(502, { message: "bad gateway" }); });
    expect(sim.subTaskState()).toBe("stopped_for_owner");
    expect(sim.wgState()).toBe("stopped_for_owner");
    expect(sim.events("merge_failed")).toHaveLength(1);
    expect(countScopeLockRows(sim.dbFile, sim.requireWg())).toBe(0);
    expect(sim.githubCalls.length, "每轮至少读一次 GitHub：首次 + 重试").toBeGreaterThanOrEqual(MAX_INSPECT_RETRIES + 1);
    expect(sim.mergeCalls).toHaveLength(0);
  });

  it("#283 5a⑦ 对照：502 只出现一次、随后恢复 → 不停机，照常走到等交办人点头", async () => {
    const sim = await runInspectWith((s) => {
      let failed = false;
      s.githubFault = () => { if (failed) return null; failed = true; return jsonResponse(502, { message: "bad gateway" }); };
    });
    expect(sim.subTaskState()).toBe("awaiting_owner_merge_approval");
    expect(sim.events("merge_failed")).toHaveLength(0);
  });
});

describe("#283 5a⑦ 确定性不通过必发 merge_gate_blocked", () => {
  it.each([
    ["越出冻结范围", (s: FastLaneSim) => { addChangedFile(s, "apps/server/src/outside/elsewhere.ts"); }],
    ["碰受保护路径", (s: FastLaneSim) => { addChangedFile(s, ".github/workflows/ci.yml"); }],
    ["超 fast_track_max_files", (s: FastLaneSim) => { addChangedFile(s, "apps/server/src/demo/widget-extra-a.ts"); addChangedFile(s, "apps/server/src/demo/widget-extra-b.ts"); }],
  ] as const)("#283 5a⑦ %s → merge_gate_blocked，直接 escalated_to_full_track / 工作组 escalated、放锁", async (label, mutate) => {
    const sim = await runInspectWith(mutate);
    expect(sim.events("merge_gate_blocked"), label).toHaveLength(1);
    expect(sim.subTaskState()).toBe("escalated_to_full_track");
    expect(sim.wgState()).toBe("escalated");
    expect(countScopeLockRows(sim.dbFile, sim.requireWg())).toBe(0);
  });

  it("#283 5a⑦ 其余不通过（封存测试在提交树上被改）→ merge_gate_blocked，计入打回计数回 rework_required", async () => {
    const sim = await runInspectWith(tamperSealedTest);
    expect(sim.events("merge_gate_blocked")).toHaveLength(1);
    expect(sim.subTaskState()).toBe("rework_required");
  });

  it("#283 5a⑦ 其余不通过计入打回计数：返工后新提交再被挡一次（快车道打回上限 1 次）→ 升 escalated_to_full_track", async () => {
    const sim = await runInspectWith(tamperSealedTest);
    expect(sim.subTaskState()).toBe("rework_required");
    useCommitChain(sim.scenario, 3);
    expect((await completeWork(sim)).accepted, "返工后交新提交").toBe(true);
    await passCi(sim);
    expect(sim.subTaskState()).toBe("awaiting_verification");
    expect((await verify(sim, "passed")).accepted).toBe(true);
    await sim.settle();
    await sim.advance(20, 60_000, () => sim.subTaskState() !== "awaiting_merge");
    expect(sim.events("merge_gate_blocked")).toHaveLength(2);
    expect(sim.subTaskState()).toBe("escalated_to_full_track");
    expect(sim.wgState()).toBe("escalated");
    expect(countScopeLockRows(sim.dbFile, sim.requireWg())).toBe(0);
  });

  it("#283 5a⑦ 上面各种情况走完，没有一张小工单滞留在 awaiting_merge", async () => {
    const sim = await runInspectWith((s) => { addChangedFile(s, "apps/server/src/outside/x.ts"); });
    expect(sim.subTaskState()).not.toBe("awaiting_merge");
    const ok = newSim();
    await driveThroughVerification(ok);
    expect(ok.subTaskState()).not.toBe("awaiting_merge");
  });
});
