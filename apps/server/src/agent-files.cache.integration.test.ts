// 验收测试：#514 第 4 条，按（机器，仓库根）缓存文件清单。只数 git 的 ls-files 调用跑了几次、在哪个仓库里跑
// （PATH 上的 git 是记账的包装，再转给真 git，见夹具），不管后台内部怎么缓存；缓存时长由工人定，这里不拨时钟。
import { expect, it } from "vitest";
import { gitFolder, isInside, listings, okReply, sortedPaths } from "./agent-files-reply-test-fixture.ts";
import { withFilesEnv } from "./agent-files-test-fixture.ts";

const REPO_A = { committed: ["alpha.ts", "lib/alpha-util.ts", "readme.md"] };
const REPO_B = { committed: ["beta.ts", "lib/beta-util.ts"] };

it("第 4 条：缓存期内对同一仓库换几个 query 问，git 只列一次；refresh=true 再列一次", async () => {
  await withFilesEnv({ repos: { a: REPO_A }, terminals: [{ name: "claude-a", provider: "claude", cwd: "a" }] }, async (env) => {
    const agentId = env.agentId("claude-a");
    okReply(await env.listFiles(agentId));
    okReply(await env.listFiles(agentId, { query: "al" }));
    okReply(await env.listFiles(agentId, { query: "util" }));
    expect(sortedPaths(okReply(await env.listFiles(agentId, { query: "readme" })))).toEqual(["readme.md"]);
    expect(listings(env.gitRuns())).toHaveLength(1);

    okReply(await env.listFiles(agentId, { query: "al", refresh: true }));
    expect(listings(env.gitRuns())).toHaveLength(2);
    okReply(await env.listFiles(agentId, { query: "beta" }));
    expect(listings(env.gitRuns())).toHaveLength(2);
  });
});

it("第 4 条：同时发几个请求，git 只列一次", async () => {
  await withFilesEnv({
    repos: { a: REPO_A }, terminals: [{ name: "claude-a", provider: "claude", cwd: "a" }], gitDelayMs: 600,
  }, async (env) => {
    const agentId = env.agentId("claude-a");
    const replies = await Promise.all(["", "a", "lib", "re"].map((query) => env.listFiles(agentId, { query })));
    for (const reply of replies) okReply(reply);
    expect(listings(env.gitRuns())).toHaveLength(1);
  });
});

it("第 4 条：同一台机器上另一个仓库的 AI 单独跑（各在自己的仓库列一次，之后各用各的缓存）", async () => {
  await withFilesEnv({
    repos: { a: REPO_A, b: REPO_B },
    terminals: [{ name: "claude-a", provider: "claude", cwd: "a" }, { name: "claude-b", provider: "claude", cwd: "b/lib" }],
  }, async (env) => {
    const a = okReply(await env.listFiles(env.agentId("claude-a")));
    const b = okReply(await env.listFiles(env.agentId("claude-b")));
    expect(sortedPaths(a)).toEqual([...REPO_A.committed].sort());
    expect(sortedPaths(b)).toEqual([...REPO_B.committed].sort());
    const runs = listings(env.gitRuns());
    expect(runs).toHaveLength(2);
    expect(runs.filter((run) => isInside(gitFolder(run), env.dirOf("a")))).toHaveLength(1);
    expect(runs.filter((run) => isInside(gitFolder(run), env.dirOf("b")))).toHaveLength(1);

    okReply(await env.listFiles(env.agentId("claude-a"), { query: "x" }));
    okReply(await env.listFiles(env.agentId("claude-b"), { query: "x" }));
    expect(listings(env.gitRuns())).toHaveLength(2);
  });
});
