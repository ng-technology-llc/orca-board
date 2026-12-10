import { expect, it } from "vitest";
import { withOtherGroupEnv } from "./project-other-group-test-fixture.ts";
import {
  PROJECT_IDS, SETTLE, crew, layout, makeFolders, readLayout, terminal, type TerminalKind,
} from "./project-work-group-test-fixture.ts";

// #460 验收第 1–3 条：后台用假的 herdr-core 摆出带 `group` 标签的终端，看 `/api/agents`（agents.list）返回的分组。
// 仓库 A、C、D 都是测试里临时建的真 git 仓库，远端地址是造的；X 是临时目录里不在任何仓库里的文件夹。
// 「在 A 组」＝在项目号等于仓库 A 远端算出的项目号的那一组。每条都比整份返回的非空分组，
// 所以「B 仍在 D 组」「没有多出来的组」「每个终端只在一组」一起判。
// 终端编号：本机的 `tN` 在接口里是 `m1:tN`。

const AT_G1 = { lead: "t2", worker: "t3", reviewer: "t4", verifier: "t5" } as const;
const G1_IDS = ["m1:t2", "m1:t3", "m1:t4", "m1:t5"];

const KINDS: readonly { readonly label: string; readonly kind: TerminalKind }[] = [
  { label: "AI", kind: "claude" },
  { label: "普通终端", kind: "shell" },
];

it.each(KINDS)(
  "#460 验收 1 整组同项目（$label）：底座 B 在仓库 D、没 group 没 parent；L（g1，在 X，parent B）、W（g1，在仓库 A，parent L）、R、V（g1，在 X，parent L）→ L、W、R、V 都在 A 组，B 仍在 D 组",
  async ({ kind }) => {
    await withOtherGroupEnv({
      layout: (root) => {
        const f = makeFolders(root);
        const x = f.loose("x");
        return [
          terminal("t1", kind, f.D, null),
          ...crew({ kind, group: "g1", at: AT_G1, leadParent: "t1", leadCwd: x, workerCwd: f.A, checkerCwd: x }),
        ];
      },
    }, async ({ boot }) => {
      const server = await boot();
      await expect.poll(() => readLayout(server), { ...SETTLE, message: "L、W、R、V 在 A 组，B 在 D 组" })
        .toEqual(layout({ A: G1_IDS, D: ["m1:t1"] }));
    });
  },
);

// L 在仓库 D、W 在仓库 A，各一人，一样多：照第 1 条按项目号排，A（repo:e982…）在 D（repo:f33d…）前面，所以整组在 A。
// 若按负责人的文件夹认，整组会到 D；本条就是要它不到 D。
it("#460 验收 2 不按负责人的文件夹：L 的文件夹改在仓库 D 里（其余同第 1 条）→ L 仍在 A 组，整组在 A 组，B 在 D 组", async () => {
  expect(PROJECT_IDS.A < PROJECT_IDS.D, "前提：仓库 A 的项目号排在仓库 D 前面").toBe(true);
  await withOtherGroupEnv({
    layout: (root) => {
      const f = makeFolders(root);
      const x = f.loose("x");
      return [
        terminal("t1", "claude", f.D, null),
        ...crew({ kind: "claude", group: "g1", at: AT_G1, leadParent: "t1", leadCwd: f.D, workerCwd: f.A, checkerCwd: x }),
      ];
    },
  }, async ({ boot }) => {
    const server = await boot();
    await expect.poll(() => readLayout(server), { ...SETTLE, message: "L 在仓库 D 里仍在 A 组" })
      .toEqual(layout({ A: G1_IDS, D: ["m1:t1"] }));
  });
});

// g1：L t2、W t3、R t4、V t5；g2：L t6、W t7、R t8、V t9。两组的 L 都是 B（t1）开的、在各自的 X 里；
// 两个 W 在仓库 A 的两份 clone 里（远端相同，是同一个项目）。
it("#460 验收 3 两个组：g1、g2 各一套负责人、工人、审查、验收，两组的工人都在仓库 A → 8 个终端都在 A 组，返回里没有因为它们多出来的组", async () => {
  await withOtherGroupEnv({
    layout: (root) => {
      const f = makeFolders(root);
      const x1 = f.loose("x-g1");
      const x2 = f.loose("x-g2");
      const secondA = f.cloneOf("A", "work/alpha-repo-second");
      return [
        terminal("t1", "claude", f.D, null),
        ...crew({ kind: "claude", group: "g1", at: AT_G1, leadParent: "t1", leadCwd: x1, workerCwd: f.A, checkerCwd: x1 }),
        ...crew({
          kind: "claude", group: "g2", at: { lead: "t6", worker: "t7", reviewer: "t8", verifier: "t9" },
          leadParent: "t1", leadCwd: x2, workerCwd: secondA, checkerCwd: x2,
        }),
      ];
    },
  }, async ({ boot }) => {
    const server = await boot();
    await expect.poll(() => readLayout(server), { ...SETTLE, message: "8 个终端都在 A 组，只有 A、D 两组" })
      .toEqual(layout({ A: [...G1_IDS, "m1:t6", "m1:t7", "m1:t8", "m1:t9"], D: ["m1:t1"] }));
  });
});
