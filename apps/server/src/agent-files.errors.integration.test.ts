// 验收测试：#514 第 7 条，出错（不在仓库里、找不到 git）。错误码名、原因名由工人定：这里只断言「不是 2xx、是
// #514 新加的、在 packages/contract 登记过的错误码，中英文词典里都有它的文字、带原因」，「不在仓库里」的原因跟
// 别的原因不同。超时见 agent-files.timeout.e2e.test.ts。
import { expect, it } from "vitest";
import { expectFilesError } from "./agent-files-errors-test-fixture.ts";
import { notInRepoReason } from "./agent-files-not-in-repo-test-fixture.ts";
import { BOX2, withFilesEnv } from "./agent-files-test-fixture.ts";

const REPO = { committed: ["tracked.txt"] };
const IN_REPO = { name: "claude-a", provider: "claude", cwd: "app" } as const;

it("第 7 条：工作目录不在 git 仓库里：返回新错误码和原因，中英文词典里都有文字", async () => {
  expect(await notInRepoReason()).not.toBe("");
});

it("第 7 条：找不到 git：返回新错误码，原因跟「不在仓库里」不同", async () => {
  const notInRepo = await notInRepoReason();
  await withFilesEnv({ repos: { app: REPO }, terminals: [IN_REPO], git: "missing" }, async (env) => {
    const { reason } = await expectFilesError(await env.listFiles(env.agentId(IN_REPO.name)));
    expect(reason).not.toBe(notInRepo);
  });
});

it("第 7 条：别的机器上找不到 git：返回新错误码，原因跟「不在仓库里」不同", async () => {
  const notInRepo = await notInRepoReason();
  await withFilesEnv({ repos: { app: REPO }, terminals: [{ ...IN_REPO, machine: BOX2 }], git: "missing" }, async (env) => {
    const { reason } = await expectFilesError(await env.listFiles(env.agentId(IN_REPO.name)));
    expect(reason).not.toBe(notInRepo);
  });
});
