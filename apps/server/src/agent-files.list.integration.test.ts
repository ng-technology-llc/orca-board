// 验收测试：#514（#470 第 1 张小单）按 AI 的工作目录列出所在 git 仓库的文件：第 1、3、6、8 条。
// 用临时目录里真的 git 仓库和 #449 的假 herdr-core，不起真 AI（见 agent-files-test-fixture.ts）。
// 只测外面看得到的行为：GET /api/agents/{agentId}/files 的返回。每个用例名标明对应第几条。
import { AgentIdSchema, LOCAL_MACHINE_CODE, RemoteRepoProjectIdSchema } from "@orca-board/contract";
import { expect, it } from "vitest";
import { errorCode, listings, okReply, sortedPaths } from "./agent-files-reply-test-fixture.ts";
import { withFilesEnv, type RepoSpec } from "./agent-files-test-fixture.ts";

const REPO: RepoSpec = {
  committed: ["tracked.txt", "src/deep/nested.ts", "docs/guide.md"],
  untracked: ["untracked-new.md", "src/fresh.ts"],
  ignoreRules: ["*.log", "build/"],
  ignored: ["debug.log", "src/deep/trace.log", "build/out.js", "build/sub/more.js"],
};
const EXPECTED = [".gitignore", "docs/guide.md", "src/deep/nested.ts", "src/fresh.ts", "tracked.txt", "untracked-new.md"].sort();
const BIG_LIMIT = 200;

it("第 1 条：root 是仓库根的绝对路径；files 有提交过的和没提交的新文件（相对根、/ 分隔），没有 .gitignore 里的，没有文件夹", async () => {
  await withFilesEnv({ repos: { app: REPO }, terminals: [{ name: "claude-a", provider: "claude", cwd: "app" }] }, async (env) => {
    const reply = okReply(await env.listFiles(env.agentId("claude-a"), { limit: BIG_LIMIT }));
    expect(reply.root).toBe(env.dirOf("app"));
    expect(sortedPaths(reply)).toEqual(EXPECTED);
    expect(reply.truncated).toBe(false);
    for (const folder of ["src", "src/deep", "docs", "build"]) {
      expect(reply.files.map((file) => file.path)).not.toContain(folder);
      expect(reply.files.map((file) => file.path)).not.toContain(`${folder}/`);
    }
  });
});

it("第 3 条：AI 的工作目录是仓库里的子目录时，root 仍是仓库根，列的仍是整个仓库", async () => {
  await withFilesEnv({ repos: { app: REPO }, terminals: [{ name: "claude-sub", provider: "claude", cwd: "app/src/deep" }] }, async (env) => {
    const reply = okReply(await env.listFiles(env.agentId("claude-sub"), { limit: BIG_LIMIT }));
    expect(reply.root).toBe(env.dirOf("app"));
    expect(sortedPaths(reply)).toEqual(EXPECTED);
  });
});

it("第 6 条：agy 的 AI 一样返回文件清单（跟 Claude 的 AI 同样的 root 和 files），也不起 AI", async () => {
  await withFilesEnv({ repos: { app: REPO }, terminals: [{ name: "agy-a", provider: "agy", cwd: "app" }] }, async (env) => {
    const reply = okReply(await env.listFiles(env.agentId("agy-a"), { limit: BIG_LIMIT }));
    expect(reply.root).toBe(env.dirOf("app"));
    expect(sortedPaths(reply)).toEqual(EXPECTED);
    expect(env.aiStarts()).toBe(0);
  });
});

it("第 8 条：用 AI 角色的凭证（还有单干 AI 的凭证）调这个接口被拒（只给交办人），也不跑 git 列文件", async () => {
  await withFilesEnv({ repos: { app: REPO }, terminals: [{ name: "claude-a", provider: "claude", cwd: "app" }] }, async (env) => {
    const agentId = env.agentId("claude-a");
    const roleToken = env.server.authService.issueCredential({
      kind: "role", role: "liaison", machineCode: LOCAL_MACHINE_CODE,
      projectId: RemoteRepoProjectIdSchema.parse("repo:0123456789abcdef01234567"), workGroupId: null, issueNumber: null,
    }).token;
    const agentToken = env.server.authService.issueCredential({
      kind: "standalone_agent", machineCode: LOCAL_MACHINE_CODE, agentId: AgentIdSchema.parse(agentId),
    }).token;
    expect((await env.listFiles(agentId, { token: roleToken })).status).toBe(403);
    expect((await env.listFiles(agentId, { token: agentToken })).status).toBe(403);
    expect(listings(env.gitRuns())).toEqual([]);
    okReply(await env.listFiles(agentId));
  });
});

it("第 8 条：AI 不存在返回 AGENT_NOT_FOUND", async () => {
  await withFilesEnv({ repos: { app: REPO }, terminals: [{ name: "claude-a", provider: "claude", cwd: "app" }] }, async (env) => {
    const reply = await env.listFiles(`${LOCAL_MACHINE_CODE}:no-such-agent-514`);
    expect(errorCode(reply)).toBe("AGENT_NOT_FOUND");
    expect(listings(env.gitRuns())).toEqual([]);
  });
});
