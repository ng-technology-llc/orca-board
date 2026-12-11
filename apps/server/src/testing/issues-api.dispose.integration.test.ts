// #533（#426 第 3 张小单）负责人补充：服务启动时建 GitHub 读取底层，关闭流程里调它的 dispose()。
// 从外面看就是：gh 还没回话时服务被停，stop() 很快返回，返回后它起的 gh 进程一个也不剩。夹具见 issues-api-test-fixture.ts。
import { expect, it, vi } from "vitest";
import { openIssue } from "./issues-api-gh-test-fixture.ts";
import { callIssues, withIssuesEnv } from "./issues-api-test-fixture.ts";

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ESRCH") return false;
    throw err;
  }
}

it("#533 负责人补充 关闭服务时调 GitHub 底层的 dispose：卡住的 gh 进程在 stop() 返回时已被收掉", async () => {
  await withIssuesEnv({ members: [], data: { mode: "timeout", issues: [openIssue(4)], prs: [] } }, async ({ env, server, projectIds, gh }) => {
    const pending = callIssues(server, "list", { projectId: projectIds.repo }).catch((err: unknown) => ({ failed: String(err) }));
    await vi.waitFor(() => {
      expect(gh.calls().length).toBeGreaterThan(0);
    }, { timeout: 1_500, interval: 25 });
    const pids = gh.calls().map((c) => c.pid);
    expect(pids.some(isAlive)).toBe(true);

    const started = Date.now();
    await env.stop(server);
    expect(Date.now() - started).toBeLessThan(2_000);
    await vi.waitFor(() => {
      expect(pids.filter(isAlive)).toEqual([]);
    }, { timeout: 1_000, interval: 25 });
    await pending;
  });
});
