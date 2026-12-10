import { expect, it } from "vitest";
import { withOtherGroupEnv } from "./project-other-group-test-fixture.ts";
import { SETTLE, crew, layout, makeFolders, readLayout, terminal } from "./project-work-group-test-fixture.ts";

// #460 验收第 6 条：跟着 parent 找项目时（#434 的规则），找到的祖先是组员，就用组的项目。
// 看 `/api/agents`（agents.list）返回的分组，比整份返回的非空分组。仓库 A、C、D 是临时建的真 git 仓库（远端是造的），
// X 是不在任何仓库里的文件夹。

// 第 1 条的那一组：t1 底座 B（仓库 D）；g1：t2 L、t3 W（仓库 A）、t4 R、t5 V；t6 是 W 开的普通终端，在 X、没 group。
it("#460 验收 6 跟着 parent：W 开的、在 X 里、没有 group 标签的普通终端在 A 组", async () => {
  await withOtherGroupEnv({
    layout: (root) => {
      const f = makeFolders(root);
      const x = f.loose("x");
      return [
        terminal("t1", "claude", f.D, null),
        ...crew({
          kind: "claude", group: "g1", at: { lead: "t2", worker: "t3", reviewer: "t4", verifier: "t5" },
          leadParent: "t1", leadCwd: x, workerCwd: f.A, checkerCwd: x,
        }),
        terminal("t6", "shell", f.loose("x-worker-shell"), "t3"),
      ];
    },
  }, async ({ boot }) => {
    const server = await boot();
    await expect.poll(() => readLayout(server), { ...SETTLE, message: "W 开的普通终端跟着 W 在组的项目 A" })
      .toEqual(layout({ A: ["m1:t2", "m1:t3", "m1:t4", "m1:t5", "m1:t6"], D: ["m1:t1"] }));
  });
});

// 同一条规矩，工人自己的文件夹跟组的项目不一样时：g1 的 L t2（X，parent B）开了 t3、t4（仓库 A）和 W t5（仓库 C），
// 组里 A 两人、C 一人，组的项目是 A（第 4 条）。W 开的普通终端 t6 在 X、没 group：找到的祖先 W 是组员，
// 用组的项目 A，不用 W 自己所在的 C。
it("#460 验收 6 跟着 parent（工人在仓库 C、组的项目是 A）：W 开的、在 X 里、没有 group 标签的普通终端在 A 组，不在 W 自己所在的 C 组", async () => {
  await withOtherGroupEnv({
    layout: (root) => {
      const f = makeFolders(root);
      const g1 = { group: "g1" };
      return [
        terminal("t1", "claude", f.D, null),
        terminal("t2", "claude", f.loose("x"), "t1", g1),
        terminal("t3", "claude", f.A, "t2", g1),
        terminal("t4", "claude", f.cloneOf("A", "work/alpha-repo-second"), "t2", g1),
        terminal("t5", "claude", f.C, "t2", g1),
        terminal("t6", "shell", f.loose("x-worker-shell"), "t5"),
      ];
    },
  }, async ({ boot }) => {
    const server = await boot();
    await expect.poll(() => readLayout(server), { ...SETTLE, message: "W 开的普通终端用组的项目 A" })
      .toEqual(layout({ A: ["m1:t2", "m1:t3", "m1:t4", "m1:t5", "m1:t6"], D: ["m1:t1"] }));
  });
});
