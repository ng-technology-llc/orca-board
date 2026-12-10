import { expect, it } from "vitest";
import { withOtherGroupEnv } from "./project-other-group-test-fixture.ts";
import { PROJECT_IDS, SETTLE, layout, makeFolders, readLayout, terminal } from "./project-work-group-test-fixture.ts";

// #460 验收第 4 条：组的项目是组员按所在文件夹认出的项目里人数最多的那个；一样多时按项目号排序取第一个。
// 看 `/api/agents`（agents.list）返回的分组，比整份返回的非空分组。仓库 A、C、D 是临时建的真 git 仓库（远端是造的），
// X 是不在任何仓库里的文件夹。两条都带一个底座 B（t1，在仓库 D，没 group），负责人 L 是 B 开的：
// 按 parent 找会找到 D，按组的规则不该到 D。

// 在 C 里的组员排在最前（t2，地址最小、最先建），「取第一个组员」的做法过不了。
it("#460 验收 4 人数最多：g3 两个组员在仓库 A、一个在仓库 C（负责人在 X）→ 整组在 A 组", async () => {
  await withOtherGroupEnv({
    layout: (root) => {
      const f = makeFolders(root);
      const g3 = { group: "g3" };
      return [
        terminal("t1", "claude", f.D, null),
        terminal("t2", "claude", f.C, "t5", g3),
        terminal("t3", "claude", f.A, "t5", g3),
        terminal("t4", "claude", f.cloneOf("A", "work/alpha-repo-second"), "t5", g3),
        terminal("t5", "claude", f.loose("x"), "t1", g3),
      ];
    },
  }, async ({ boot }) => {
    const server = await boot();
    await expect.poll(() => readLayout(server), { ...SETTLE, message: "A 两人、C 一人，整组在 A" })
      .toEqual(layout({ A: ["m1:t2", "m1:t3", "m1:t4", "m1:t5"], D: ["m1:t1"] }));
  });
});

// 期望哪组：仓库 C 的项目号 repo:dfc7… 排在仓库 A 的 repo:e982… 前面，所以一样多时整组在 C 组。
// 在 A 里的组员排在前面（t2），在 C 里的排在后面（t3），「取第一个组员」的做法过不了。
it("#460 验收 4 一样多：g3 一个组员在仓库 A、一个在仓库 C（负责人在 X）→ 整组在项目号排前的 C 组", async () => {
  expect(PROJECT_IDS.C < PROJECT_IDS.A, "前提：仓库 C 的项目号排在仓库 A 前面").toBe(true);
  await withOtherGroupEnv({
    layout: (root) => {
      const f = makeFolders(root);
      const g3 = { group: "g3" };
      return [
        terminal("t1", "claude", f.D, null),
        terminal("t2", "claude", f.A, "t4", g3),
        terminal("t3", "claude", f.C, "t4", g3),
        terminal("t4", "claude", f.loose("x"), "t1", g3),
      ];
    },
  }, async ({ boot }) => {
    const server = await boot();
    await expect.poll(() => readLayout(server), { ...SETTLE, message: "A、C 各一人，整组在项目号排前的 C" })
      .toEqual(layout({ C: ["m1:t2", "m1:t3", "m1:t4"], D: ["m1:t1"] }));
  });
});
