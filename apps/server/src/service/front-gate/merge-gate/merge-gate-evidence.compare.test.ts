// #243 验收预写：合入门拿 pulls/{pr}/files、pulls/{pr}/commits 跟 compare/{base.sha}...{expectedCommitSha} 对账。
// 只替最底层 runApi。每个反例里两次读 PR 头都没变、各接口自己的总数也对得上，只有两边集合差一个文件或一个提交。
// 本文件：4b⑨。
import { expect, it } from "vitest";
import { fakeSha } from "./merge-gate-fake-shapes-test-fixture.ts";
import {
  HELPER_PATH,
  IMPL_PATH,
  baselineScenario,
  noreplyEmail,
  rejected,
  runGate,
} from "./merge-gate-scenario-test-fixture.ts";

it("#243 4b⑨ 正例：PR 的文件和提交跟 compare 完全一致 → 放行", async () => {
  await expect(runGate(baselineScenario())).resolves.toMatchObject({ ok: true });
});

it("#243 4b⑨ pulls/{pr}/files 比 compare 多一个文件（仍在冻结范围内）→ evidence_inconsistent", async () => {
  const scenario = baselineScenario();
  scenario.state.prFiles.push({ filename: HELPER_PATH, status: "modified" });
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("evidence_inconsistent"));
});

it("#243 4b⑨ pulls/{pr}/files 比 compare 少一个文件 → evidence_inconsistent", async () => {
  const scenario = baselineScenario();
  scenario.state.prFiles = scenario.state.prFiles.filter((file) => file.filename !== IMPL_PATH);
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("evidence_inconsistent"));
});

it("#243 4b⑨ pulls/{pr}/commits 比 compare 多一个提交（也已登记且 noreply）→ evidence_inconsistent", async () => {
  const scenario = baselineScenario();
  const extra = { sha: fakeSha("extra-commit"), parentSha: scenario.state.baseSha, authorEmail: noreplyEmail(77) };
  scenario.state.prCommits.unshift(extra);
  scenario.registered.push({ sha: extra.sha, allNoreply: true });
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("evidence_inconsistent"));
});

it("#243 4b⑨ pulls/{pr}/commits 比 compare 少一个提交（compare 里那个也已登记）→ evidence_inconsistent", async () => {
  const scenario = baselineScenario();
  scenario.state.prCommits.shift();
  expect(scenario.state.prCommits.at(-1)?.sha).toBe(scenario.state.headSha);
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("evidence_inconsistent"));
});
