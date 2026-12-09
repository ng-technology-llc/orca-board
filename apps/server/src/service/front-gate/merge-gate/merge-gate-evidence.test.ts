// #243 验收预写：合入门按 expectedCommitSha 只读取证。只替最底层 runApi（假 GitHub 照 REST 真实字段），
// 每条先放一个「全对时放行」的正例，再逐类只弄坏一处、断言返回对应拒绝码。
// 本文件：正例、4b①（封存测试在目标提交树上被改）、4b⑤（多提交 PR 逐提交前台登记）、4b⑥（取证前后 PR 头漂移）。
import { expect, it } from "vitest";
import { fakeSha, gitBlobOid } from "./merge-gate-fake-shapes-test-fixture.ts";
import {
  IMPL_PATH,
  SEALED_TEST_CONTENT,
  SEALED_TEST_PATH,
  baselineScenario,
  rejected,
  runGate,
  type GateScenario,
} from "./merge-gate-scenario-test-fixture.ts";

function editTreeFile(scenario: GateScenario, path: string, edit: (file: { path: string; mode: string; content: string }) => { path: string; mode: string; content: string }): void {
  scenario.state.treeFiles = scenario.state.treeFiles.map((file) => (file.path === path ? edit(file) : file));
}

it("#243 正例：两个提交都登记、必需检查全绿、文件不越界、封存测试原样、PR 头不动 → 放行", async () => {
  await expect(runGate(baselineScenario())).resolves.toMatchObject({ ok: true });
});

it("#243 4b① 正例：树里别的文件可以是 100755（只核封存测试）→ 放行", async () => {
  const scenario = baselineScenario();
  expect(scenario.state.treeFiles.some((file) => file.mode === "100755")).toBe(true);
  await expect(runGate(scenario)).resolves.toMatchObject({ ok: true });
});

it("#243 4b① 封存测试在目标提交树上被改 1 个字节 → sealed_test_mismatch", async () => {
  const scenario = baselineScenario();
  const tampered = SEALED_TEST_CONTENT.replace("toBe(4)", "toBe(5)");
  expect(Buffer.byteLength(tampered)).toBe(Buffer.byteLength(SEALED_TEST_CONTENT));
  editTreeFile(scenario, SEALED_TEST_PATH, (file) => ({ ...file, content: tampered }));
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("sealed_test_mismatch"));
});

it("#243 4b① 封存测试内容不变但模式被改成 100755 → sealed_test_mismatch", async () => {
  const scenario = baselineScenario();
  editTreeFile(scenario, SEALED_TEST_PATH, (file) => ({ ...file, mode: "100755" }));
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("sealed_test_mismatch"));
});

it("#243 4b① 封存测试从目标提交树上被删 → sealed_test_mismatch", async () => {
  const scenario = baselineScenario();
  const { state } = scenario;
  state.treeFiles = state.treeFiles.filter((file) => file.path !== SEALED_TEST_PATH);
  state.prFiles = state.prFiles.filter((file) => file.filename !== SEALED_TEST_PATH);
  state.compareFiles = state.compareFiles.filter((file) => file.filename !== SEALED_TEST_PATH);
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("sealed_test_mismatch"));
});

it("#243 4b① 树上 blobOid 与封存一致、但 git/blobs 取回的内容 SHA-256 对不上 → sealed_test_mismatch", async () => {
  const scenario = baselineScenario();
  const sealed = scenario.sealedTests[0];
  expect(sealed?.blobOid).toBe(gitBlobOid(SEALED_TEST_CONTENT));
  scenario.state.blobOverrides.set(sealed?.blobOid ?? "", SEALED_TEST_CONTENT.replace("toBe(4)", "toBe(5)"));
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("sealed_test_mismatch"));
});

it("#243 4b① 树上封存测试的 blobOid 被换成另一个（取回内容的 SHA-256 仍与封存一致）→ sealed_test_mismatch", async () => {
  const scenario = baselineScenario();
  const otherOid = fakeSha("some-other-blob");
  scenario.state.treeOidOverrides.set(SEALED_TEST_PATH, otherOid);
  scenario.state.blobOverrides.set(otherOid, SEALED_TEST_CONTENT);
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("sealed_test_mismatch"));
});

it("#243 4b① 正例：实现文件被改不影响封存测试核对 → 放行", async () => {
  const scenario = baselineScenario();
  editTreeFile(scenario, IMPL_PATH, (file) => ({ ...file, content: `${file.content}// tweak\n` }));
  await expect(runGate(scenario)).resolves.toMatchObject({ ok: true });
});

it("#243 4b⑤ PR 含 2 个提交，只有末个提交在 front_gate_pushed_commits、首个不在 → commit_not_front_gated", async () => {
  const scenario = baselineScenario();
  const [first, last] = scenario.state.prCommits;
  expect(last?.sha).toBe(scenario.state.headSha);
  scenario.registered = scenario.registered.filter((row) => row.sha !== first?.sha);
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("commit_not_front_gated"));
});

it("#243 4b⑤ PR 含 2 个提交，末个提交没登记、首个登记了 → commit_not_front_gated", async () => {
  const scenario = baselineScenario();
  scenario.registered = scenario.registered.filter((row) => row.sha !== scenario.state.headSha);
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("commit_not_front_gated"));
});

it("#243 4b⑥ 取证开始时 PR 头等于 expectedCommitSha，取证读完后再读 pulls/{pr} 头已漂移 → head_sha_mismatch", async () => {
  const scenario = baselineScenario();
  scenario.state.headAfterEvidence = fakeSha("pushed-after-evidence");
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("head_sha_mismatch"));
});

it("#243 4b⑥ 第一次读 pulls/{pr} 时头就不是 expectedCommitSha → head_sha_mismatch", async () => {
  const scenario = baselineScenario();
  scenario.state.prHeadSha = fakeSha("pushed-before-evidence");
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("head_sha_mismatch"));
});

it("#243 4b⑥ 取证前读 pulls/{pr} 头还不是 expectedCommitSha、取证读完后再读又变成了它（前后两次读不一致）→ head_sha_mismatch", async () => {
  const scenario = baselineScenario();
  scenario.state.prHeadSha = fakeSha("old-head-before-evidence");
  scenario.state.headAfterEvidence = scenario.state.headSha;
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("head_sha_mismatch"));
});
