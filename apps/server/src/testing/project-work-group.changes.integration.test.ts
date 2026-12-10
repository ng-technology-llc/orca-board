import { expect, it } from "vitest";
import { withOtherGroupEnv } from "./project-other-group-test-fixture.ts";
import {
  SETTLE, crew, layout, makeFolders, readLayout, readPlaces, terminal,
} from "./project-work-group-test-fixture.ts";

// #460 验收第 5、7 条：组员进出、换文件夹时 `/api/agents`（agents.list）返回的分组怎么跟着变。
// 仓库 A、C、D 是临时建的真 git 仓库（远端是造的），X 是不在任何仓库里的文件夹。
// 新终端由假的 herdr-core 推 created 事件；终端关掉推 removed 事件；换文件夹（cwd 变了）推 foreground 事件。

// t1 底座 B（仓库 D，没 group）；t2 负责人 L（g4，在 X，parent B）；之后来 t3 工人 W（g4，在仓库 A，parent L）。
// W 关掉之后加一个跟组无关的终端 t9（仓库 C，没 group）当分隔：它出现在返回里时，前面 W 关掉那件事后台一定已处理完，
// 这时 L 还在 A 组才算「不跳回」，不是碰巧在后台改过来之前读到的。
it("#460 验收 5 没人在仓库里，和留在上次的项目：g4 只有负责人（X，parent 是 D 里的 B）→ D 组；来了 A 里的 g4 工人 → 负责人到 A 组；关掉工人 → 负责人仍在 A 组；负责人也没了以后再来一个 g4 负责人（X，parent B）→ D 组", async () => {
  let a = "";
  let c = "";
  let x = "";
  await withOtherGroupEnv({
    layout: (root) => {
      const f = makeFolders(root);
      a = f.A;
      c = f.C;
      x = f.loose("x");
      return [
        terminal("t1", "claude", f.D, null),
        terminal("t2", "claude", x, "t1", { group: "g4" }),
      ];
    },
  }, async ({ boot, core }) => {
    const server = await boot();
    await expect.poll(() => readLayout(server), { ...SETTLE, message: "一开始组里没人在仓库里，L 跟着 parent B 在 D 组" })
      .toEqual(layout({ D: ["m1:t1", "m1:t2"] }));

    core.add(terminal("t3", "claude", a, "t2", { group: "g4" }));
    await expect.poll(() => readLayout(server), { ...SETTLE, message: "A 里的 g4 工人来了以后，L 到 A 组" })
      .toEqual(layout({ A: ["m1:t2", "m1:t3"], D: ["m1:t1"] }));

    core.remove("t3");
    await expect.poll(() => readPlaces(server, ["m1:t1", "m1:t2", "m1:t3"]), { ...SETTLE, message: "工人关掉后 L 仍在 A 组" })
      .toEqual({ "m1:t1": "D", "m1:t2": "A", "m1:t3": "absent" });
    core.add(terminal("t9", "shell", c, null));
    await expect.poll(() => readPlaces(server, ["m1:t1", "m1:t2", "m1:t9"]), { ...SETTLE, message: "分隔终端出现时 L 还在 A 组（没跳回 D）" })
      .toEqual({ "m1:t1": "D", "m1:t2": "A", "m1:t9": "C" });

    core.remove("t2");
    await expect.poll(() => readPlaces(server, ["m1:t2"]), { ...SETTLE, message: "L 已不在返回里" })
      .toEqual({ "m1:t2": "absent" });
    core.add(terminal("t4", "claude", x, "t1", { group: "g4" }));
    await expect.poll(() => readLayout(server), { ...SETTLE, message: "g4 的终端全没了以后新来的 g4 负责人照现规则在 D 组" })
      .toEqual(layout({ C: ["m1:t9"], D: ["m1:t1", "m1:t4"] }));
  });
});

// t1 底座 B（仓库 D）；g1：t2 L、t3 W（仓库 A）、t4 R、t5 V（L、R、V 在 X）。只有 W 在仓库里；W 换到仓库 C。
it("#460 验收 7 跟着变：组里只有 W 在仓库里时，W 换到仓库 C（cwd 变了）→ 整组到 C 组，A 组里不留组员", async () => {
  let c = "";
  await withOtherGroupEnv({
    layout: (root) => {
      const f = makeFolders(root);
      c = f.C;
      const x = f.loose("x");
      return [
        terminal("t1", "claude", f.D, null),
        ...crew({
          kind: "claude", group: "g1", at: { lead: "t2", worker: "t3", reviewer: "t4", verifier: "t5" },
          leadParent: "t1", leadCwd: x, workerCwd: f.A, checkerCwd: x,
        }),
      ];
    },
  }, async ({ boot, core }) => {
    const server = await boot();
    const g1 = ["m1:t2", "m1:t3", "m1:t4", "m1:t5"];
    await expect.poll(() => readLayout(server), { ...SETTLE, message: "一开始整组在 A 组" })
      .toEqual(layout({ A: g1, D: ["m1:t1"] }));

    core.moveTo("t3", c);
    await expect.poll(() => readLayout(server), { ...SETTLE, message: "W 换到仓库 C 后整组在 C 组，A 组里不留组员" })
      .toEqual(layout({ C: g1, D: ["m1:t1"] }));
  });
});
