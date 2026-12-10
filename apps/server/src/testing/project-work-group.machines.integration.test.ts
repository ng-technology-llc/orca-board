import { join } from "node:path";
import { expect, it } from "vitest";
import { makeFolder, withOtherGroupEnv } from "./project-other-group-test-fixture.ts";
import { SETTLE, crew, layout, makeFolders, readLayout, terminal } from "./project-work-group-test-fixture.ts";

// #460 验收第 8 条：工作组按电脑分，另一台电脑上同名的 `group` 不是同一组。
// 看 `/api/agents`（agents.list）返回的分组，比整份返回的非空分组。仓库 A、C、D 是临时建的真 git 仓库（远端是造的）。
// 远端电脑 box2（连着）的磁盘用临时目录里的文件夹代替，herdr-core 替后台在那里跑 git；后台给它编号 m2（`box2/tN` 是 `m2:tN`）。
// 本机：t1 底座 B（仓库 D）；g1：t2 L、t3 W（仓库 A）、t4 R、t5 V（L、R、V 在 X）。
// box2：两个 `group=g1` 的终端都在那台电脑的仓库 C 里。若两台电脑的 g1 算一组，C 两人、A 一人，本机的 g1 会被拉到 C。

it("#460 验收 8 按电脑分：另一台电脑上同样 group=g1、在仓库 C 里的终端，不把本机的 g1 拉到 C 组；它自己在 C 组", async () => {
  await withOtherGroupEnv({
    machines: { box2: "connected" },
    layout: (root) => {
      const f = makeFolders(root);
      const x = f.loose("x");
      const cOnBox2 = f.cloneOf("C", "box2-disk/gamma-repo");
      return [
        terminal("t1", "claude", f.D, null),
        ...crew({
          kind: "claude", group: "g1", at: { lead: "t2", worker: "t3", reviewer: "t4", verifier: "t5" },
          leadParent: "t1", leadCwd: x, workerCwd: f.A, checkerCwd: x,
        }),
        terminal("box2/t1", "claude", cOnBox2, null, { group: "g1" }),
        terminal("box2/t2", "claude", makeFolder(join(cOnBox2, "src")), "box2/t1", { group: "g1" }),
      ];
    },
  }, async ({ boot }) => {
    const server = await boot();
    await expect.poll(() => readLayout(server), { ...SETTLE, message: "本机 g1 在 A 组，box2 的 g1 在 C 组" })
      .toEqual(layout({ A: ["m1:t2", "m1:t3", "m1:t4", "m1:t5"], C: ["m2:t1", "m2:t2"], D: ["m1:t1"] }));
  });
});
