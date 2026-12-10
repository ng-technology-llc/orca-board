import { expect, it } from "vitest";
import { withOtherGroupEnv } from "./project-other-group-test-fixture.ts";
import {
  SETTLE, crew, layout, makeFolders, readLayout, terminal, type CrewRole,
} from "./project-work-group-test-fixture.ts";

// #460 验收第 9 条：只按 `group` 分，不看 `role` 标签；组员带不带 `role`、带什么值，分组都一样。
// 看 `/api/agents`（agents.list）返回的分组，比整份返回的非空分组。仓库 A、C、D 是临时建的真 git 仓库（远端是造的），
// X 是不在任何仓库里的文件夹。不带 `role` 的情形就是第 1、2、4 条的测试；这里每种带 `role` 的写法摆同样三组，
// 期望跟不带时一样：
// - g1（第 1 条）：t2 L（X，parent B）、t3 W（仓库 A）、t4 R、t5 V（X）→ A 组
// - g2（第 2 条）：t6 L（仓库 D，parent B）、t7 W（仓库 A 的另一份 clone）、t8 R、t9 V（X）→ A 组（一样多，A 的项目号在 D 前）
// - g3（第 4 条）：t10 L（X，parent B）、t11 在仓库 C、t12、t13 在仓库 A → A 组
// t1 底座 B 在仓库 D、没 group → D 组。

interface RoleCase {
  readonly label: string;
  /** `role` per member of g1 and g2; a member left out has no `role` label. */
  readonly crew: Partial<Record<CrewRole, string>>;
  /** `role` of g3's t10 (L), t11 (in C), t12, t13 (in A); `null` = no `role` label. */
  readonly g3: readonly [string | null, string | null, string | null, string | null];
}

const CASES: readonly RoleCase[] = [
  {
    label: "常见角色名，仓库 C 里那个叫 worker",
    crew: { lead: "lead", worker: "worker", reviewer: "reviewer", verifier: "verifier" },
    g3: ["lead", "worker", "reviewer", "verifier"],
  },
  {
    label: "角色名对调，仓库 C 里那个叫 lead",
    crew: { lead: "worker", worker: "lead", reviewer: "verifier", verifier: "reviewer" },
    g3: ["worker", "lead", "verifier", "reviewer"],
  },
  {
    label: "有的带有的不带、值为空或随便写",
    crew: { worker: "", reviewer: "lead", verifier: "anything-else" },
    g3: [null, "lead", "", "anything-else"],
  },
];

const MEMBERS = ["t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9", "t10", "t11", "t12", "t13"].map((t) => `m1:${t}`);

it.each(CASES)("#460 验收 9 不看角色（$label）：第 1、2、4 条的分组结果跟不带 role 时一样", async ({ crew: crewRoles, g3 }) => {
  await withOtherGroupEnv({
    layout: (root) => {
      const f = makeFolders(root);
      const x1 = f.loose("x-g1");
      const x2 = f.loose("x-g2");
      const g3Labels = (index: number): Record<string, string> => {
        const role = g3[index] ?? null;
        return role === null ? { group: "g3" } : { group: "g3", role };
      };
      return [
        terminal("t1", "claude", f.D, null),
        ...crew({
          kind: "claude", group: "g1", at: { lead: "t2", worker: "t3", reviewer: "t4", verifier: "t5" },
          leadParent: "t1", leadCwd: x1, workerCwd: f.A, checkerCwd: x1, roles: crewRoles,
        }),
        ...crew({
          kind: "claude", group: "g2", at: { lead: "t6", worker: "t7", reviewer: "t8", verifier: "t9" },
          leadParent: "t1", leadCwd: f.D, workerCwd: f.cloneOf("A", "work/alpha-repo-second"), checkerCwd: x2, roles: crewRoles,
        }),
        terminal("t10", "claude", f.loose("x-g3"), "t1", g3Labels(0)),
        terminal("t11", "claude", f.C, "t10", g3Labels(1)),
        terminal("t12", "claude", f.A, "t10", g3Labels(2)),
        terminal("t13", "claude", f.cloneOf("A", "work/alpha-repo-third"), "t10", g3Labels(3)),
      ];
    },
  }, async ({ boot }) => {
    const server = await boot();
    await expect.poll(() => readLayout(server), { ...SETTLE, message: "三组都在 A 组，B 在 D 组" })
      .toEqual(layout({ A: MEMBERS, D: ["m1:t1"] }));
  });
});
