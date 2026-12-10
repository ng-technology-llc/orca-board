import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  OTHER_KIND, describeGroups, groupOf, groupsHolding, makeFolder, makeRepo, partitionOf, readAgents, withOtherGroupEnv,
  type SeenAgents,
} from "./project-other-group-test-fixture.ts";
import { BoardStream, foldFrames, oldFolderProject, rewriteToOldFormat } from "./project-other-group-upgrade-test-fixture.ts";

// #434 验收第 7 条（后台这一半；页面不报错那一半在 project-other-group.board.e2e.test.ts）：
// 拿本单之前格式的数据库起新后台。旧库这样造：先用同一个 ORCA_HOME 起一次后台让它照常写库，停掉后把库改成本单之前的样子——
// 仓库外文件夹 scratch-x 里的两个 AI（t1 在跑、t3 崩了还留在看板上）的 AI 记录里的项目号，和补发窗口里它们的 agent_upserted 事件，
// 都改成旧做法给的「电脑 + 路径」项目（kind local、编号由 m1 加文件夹路径算出、名字 scratch-x）。
// 再起新后台（同一个库，不手动清数据）：`/api/agents` 照新规矩分组；看板带断开前的序号重连订阅，照常收到事件、最多改发一次快照，
// 把收到的事件依次套用后，看到的分组跟 `/api/agents` 一样。

const SETTLE = { timeout: 1_500, interval: 25 } as const;
const ALPHA_ORIGIN = "https://example.com/example-org/alpha-repo.git";

function seqOf(data: Readonly<Record<string, unknown>> | null): number {
  const seq = data?.["seq"];
  return typeof seq === "number" ? seq : -1;
}

it("#434 验收 7 升级（后台）：旧格式的 AI 记录和补发窗口里的旧格式事件不用手动清，/api/agents 照新规矩分组；看板带旧序号重连照常订阅，最多改发一次快照", async () => {
  let scratch = "";
  await withOtherGroupEnv({
    layout: (root) => {
      const alpha = makeRepo(join(root, "work", "alpha-repo"), ALPHA_ORIGIN);
      scratch = makeFolder(join(root, "loose", "scratch-x"));
      return [
        { address: "t1", name: "loose-claude", kind: "claude", cwd: scratch, parent: null },
        { address: "t2", name: "alpha-claude", kind: "claude", cwd: alpha, parent: null },
        { address: "t3", name: "crashed-claude", kind: "claude", cwd: scratch, parent: null, crashedAtMs: Date.now() - 60_000 },
      ];
    },
  }, async ({ boot, stop }) => {
    const first = await boot();
    await vi.waitFor(async () => {
      const seen = await readAgents(first);
      expect(["m1:t1", "m1:t2", "m1:t3"].filter((id) => groupsHolding(seen, id).length === 0), describeGroups(seen).join(" ")).toEqual([]);
    }, SETTLE);
    const dbFile = first.config.paths.dbFile;
    await stop(first);
    const old = oldFolderProject("m1", scratch, "scratch-x");
    const firstOldSeq = rewriteToOldFormat(dbFile, ["m1:t1", "m1:t3"], old);

    const second = await boot();
    const seen: SeenAgents = await vi.waitFor(async () => {
      const now = await readAgents(second);
      const where = describeGroups(now).join(" ");
      expect(now.groups.filter((g) => g.id === old.id || g.kind === "local").map((g) => g.name), `不该有旧的文件夹组：${where}`).toEqual([]);
      expect(now.groups.filter((g) => g.kind === OTHER_KIND).map((g) => g.members.join(",")), where).toEqual(["m1:t1,m1:t3"]);
      expect(groupOf(now, "m1:t2"), where).toMatchObject({ members: ["m1:t2"] });
      return now;
    }, SETTLE);

    const stream = await BoardStream.open(second, firstOldSeq - 1);
    try {
      await vi.waitFor(() => {
        const folded = foldFrames(stream.frames);
        const where = `收到 ${String(stream.frames.length)} 帧，套用后：${partitionOf(folded).join(" ")}`;
        expect(Math.max(-1, ...stream.frames.map((f) => seqOf(f.data))), where).toBeGreaterThanOrEqual(seen.latestSeq);
        expect(partitionOf(folded), where).toEqual(partitionOf(seen.groups));
      }, SETTLE);
    } finally {
      stream.close();
    }
    const snapshots = stream.frames.filter((f) => f.data?.["kind"] === "snapshot");
    expect(snapshots.length, "重连后最多改发一次快照").toBeLessThanOrEqual(1);
    expect(stream.frames.filter((f) => f.event === "error" || f.event === "stream-broken" || f.event === "stream-ended"), "订阅不该报错或断开").toEqual([]);
  });
});
