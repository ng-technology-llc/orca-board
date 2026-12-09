// #283 5a⑪（ADR 0023 第 5 节第一条）：验收经 orca 交测试全文（acceptance_tests_staged，不带 commitSha、每个文件带相对路径和全文）；
// 封存预检不过（不是测试文件 / 碰受保护路径 / 跟冻结范围合并后超 fast_track_max_files）拒收；
// 过了把每个文件的 (path, mode, blobOid, sha256) 封存入库，并以只读权限写进工人的工作目录。
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import { dbStoresAll } from "../../../adapters/sqlite/sqlite-fast-lane-test-fixture.ts";
import { fakeSha, gitBlobOid, sha256Hex } from "../../front-gate/merge-gate/merge-gate-fake-shapes-test-fixture.ts";
import {
  FL283, FastLaneSim, HELPER_PATH, IMPL_PATH, SEALED_TEST_CONTENT, SEALED_TEST_PATH, outcomeOf, roleIdentity, stageTests, startGroup,
} from "../sim/hub-sim-fast-lane.ts";

const sims: FastLaneSim[] = [];
afterEach(() => { while (sims.length > 0) sims.pop()?.close(); });

async function startedSim(allowedPaths?: readonly string[]): Promise<FastLaneSim> {
  const sim = new FastLaneSim({ openStore: createSqliteStoreBundle });
  sims.push(sim);
  await startGroup(sim, allowedPaths);
  expect(sim.subTaskState(), "前提：开组后等验收交测试").toBe("awaiting_acceptance_tests");
  return sim;
}

function expectNothingSealed(sim: FastLaneSim, path: string, content: string): void {
  expect(sim.subTaskState()).toBe("awaiting_acceptance_tests");
  expect(dbStoresAll(sim.dbFile, [gitBlobOid(content)]), "不应封存 blobOid").toBe(false);
  expect(dbStoresAll(sim.dbFile, [sha256Hex(content)]), "不应封存 sha256").toBe(false);
  expect(() => statSync(join(sim.workdir, path))).toThrow();
}

describe("#283 5a⑪ 交测试全文与封存预检", () => {
  it("#283 5a⑪ 预检通过：每个文件的 (path, mode, blobOid, sha256) 入库，文件以只读权限（0444）写进工人工作目录，小工单进 working", async () => {
    const sim = await startedSim();
    const res = await stageTests(sim);
    await sim.settle();
    expect(res.accepted).toBe(true);
    expect(sim.subTaskState()).toBe("working");

    const blobOid = gitBlobOid(SEALED_TEST_CONTENT);
    const sha256 = sha256Hex(SEALED_TEST_CONTENT);
    expect(dbStoresAll(sim.dbFile, [SEALED_TEST_PATH, "100644", blobOid, sha256]), "库里应记下 path、100644、blobOid、sha256").toBe(true);

    const written = join(sim.workdir, SEALED_TEST_PATH);
    expect(readFileSync(written, "utf8")).toBe(SEALED_TEST_CONTENT);
    expect(statSync(written).mode & 0o777).toBe(0o444);
  });

  it("#283 5a⑪ 预检不过：交的不是测试文件（不匹配测试运行器的包含规则）→ 拒收、不封存、不写文件", async () => {
    const sim = await startedSim();
    const content = "export const notATest = 1;\n";
    const res = await stageTests(sim, [{ path: HELPER_PATH, content }]);
    await sim.settle();
    expect(res.accepted).toBe(false);
    expectNothingSealed(sim, HELPER_PATH, content);
  });

  it("#283 5a⑪ 预检不过：测试文件放在受保护路径（命中 acceptance 命名）→ 拒收、不封存、不写文件", async () => {
    const sim = await startedSim();
    const path = "apps/server/src/demo/widget.acceptance.test.ts";
    const res = await stageTests(sim, [{ path, content: SEALED_TEST_CONTENT }]);
    await sim.settle();
    expect(res.accepted).toBe(false);
    expectNothingSealed(sim, path, SEALED_TEST_CONTENT);
  });

  it("#283 5a⑪ 预检不过：跟冻结范围合并去重后超 fast_track_max_files（3）→ 拒收、不封存、不写文件", async () => {
    const sim = await startedSim([IMPL_PATH, HELPER_PATH, "apps/server/src/demo/widget-more.ts"]);
    const res = await stageTests(sim);
    await sim.settle();
    expect(res.accepted).toBe(false);
    expectNothingSealed(sim, SEALED_TEST_PATH, SEALED_TEST_CONTENT);
  });

  it("#283 5a⑪ 快车道只收「路径 + 全文」那种；带 commitSha 和清单的旧写法（让验收自己报提交）→ 拒收", async () => {
    const sim = await startedSim();
    const res = await outcomeOf(() => sim.hub.submitRoleReport(roleIdentity("verifier", sim.requireWg()), {
      kind: "acceptance_tests_staged", workGroupId: sim.requireWg(), issueNumber: FL283.issue, commitSha: fakeSha("verifier-self-reported"),
      testFiles: [{ path: SEALED_TEST_PATH, mode: "100644", blobOid: gitBlobOid(SEALED_TEST_CONTENT), sha256: sha256Hex(SEALED_TEST_CONTENT) }],
    }));
    await sim.settle();
    expect(res.accepted).toBe(false);
    expect(sim.subTaskState()).toBe("awaiting_acceptance_tests");
  });
});
