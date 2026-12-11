// 验收测试：#514 第 7 条，git 不回（超时）。时限由工人定，所以放进 e2e 这一档（统一限时较长）；PATH 上的 git
// 包装在 ls-files / --show-toplevel 时不回（见夹具）。断言：返回 #514 的新错误码，原因跟「不在仓库里」不同；
// 别的机器上的 AI 一定经 herdr-core exec 跑 git，在后台交给 exec 的时限内返回。
import { expect, it } from "vitest";
import { expectFilesError } from "./agent-files-errors-test-fixture.ts";
import { notInRepoReason } from "./agent-files-not-in-repo-test-fixture.ts";
import { runsGit } from "./agent-files-reply-test-fixture.ts";
import { BOX2, withFilesEnv } from "./agent-files-test-fixture.ts";

const REPO = { committed: ["tracked.txt"] };
const IN_REPO = { name: "claude-a", provider: "claude", cwd: "app" } as const;
const SLACK_MS = 1_000;

it("第 7 条：别的机器上的 AI，git 不回（超时）：在时限内返回新错误码，原因跟「不在仓库里」不同", async () => {
  const notInRepo = await notInRepoReason();
  await withFilesEnv({ repos: { app: REPO }, terminals: [{ ...IN_REPO, machine: BOX2 }], git: "hang" }, async (env) => {
    const reply = await env.listFiles(env.agentId(IN_REPO.name));
    const { reason } = await expectFilesError(reply);
    expect(reason).not.toBe(notInRepo);
    const limits = env.execCalls().filter(runsGit).map((call) => call.timeout).filter((value) => value !== null);
    expect(limits.length, "git ran through herdr-core exec with a time limit").toBeGreaterThan(0);
    expect(reply.elapsedMs).toBeLessThan(Math.max(...limits) * 1_000 + SLACK_MS);
  });
});

it("第 7 条：本机的 AI，git 不回（超时）：也返回新错误码，原因跟「不在仓库里」不同", async () => {
  const notInRepo = await notInRepoReason();
  await withFilesEnv({ repos: { app: REPO }, terminals: [IN_REPO], git: "hang" }, async (env) => {
    const { reason } = await expectFilesError(await env.listFiles(env.agentId(IN_REPO.name)));
    expect(reason).not.toBe(notInRepo);
  });
});
