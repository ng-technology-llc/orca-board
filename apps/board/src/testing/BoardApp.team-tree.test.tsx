// @vitest-environment happy-dom
// #461 验收测试：第 1–6 条（左栏团队按谁管谁挂：层次、不按 parent、缺层、底座不显示、没标签照旧、两个项目分开）。
// 假数据（「标准一套」）和把左栏读成层次的办法见 ./team-tree-test-fixture.ts：
// 只看左栏 role="treeitem" 的行、文档顺序和 aria-level；同级之间谁先谁后不管。
import { t } from "@orca-board/i18n";
import { cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { BoardApp } from "../BoardApp.tsx";
import {
  IDS,
  PROJECT_A,
  PROJECT_P,
  shapeOf,
  sidebarSection,
  spec,
  standardSet,
  teamBoardProps,
  teamShape,
  waitForSidebar,
  withChanges,
  withoutKeys,
  type Shape,
  type TermSpec,
} from "./team-tree-test-fixture.ts";

afterEach(() => {
  cleanup();
});

async function show(specs: readonly TermSpec[], projectIds: readonly string[] = [PROJECT_A]): Promise<void> {
  render(<BoardApp {...teamBoardProps(specs).props} />);
  await waitForSidebar(projectIds);
}

// 小单第 1 条原文：Q（1）→ S（2）→ 组行 g1、g2（3）→ L1 / L2（4）→ W1 R1 V1 / W2 R2 V2（5）→ X（6，在 W1 下面）。
const STANDARD_SHAPE: Shape = {
  "agent-q": [1, null],
  "agent-s": [2, "agent-q"],
  "group:g1": [3, "agent-s"],
  "group:g2": [3, "agent-s"],
  "agent-l1": [4, "group:g1"],
  "agent-l2": [4, "group:g2"],
  "agent-w1": [5, "agent-l1"],
  "agent-r1": [5, "agent-l1"],
  "agent-v1": [5, "agent-l1"],
  "agent-w2": [5, "agent-l2"],
  "agent-r2": [5, "agent-l2"],
  "agent-v2": [5, "agent-l2"],
  "agent-x": [6, "agent-w1"],
};

it("标准1 层次：标准一套在左栏是 Q(1) → S(2) → 组行 g1、g2(3) → L1/L2(4) → 各组组员(5) → X(6, 在 W1 下)，组员都在本组负责人下面", async () => {
  const specs = standardSet();
  await show(specs);
  expect(...shapeOf(PROJECT_A, specs)).toEqual(STANDARD_SHAPE);
  expect(teamShape({ q: true, s: true }), "推层次的办法跟第 1 条原文一致").toEqual(STANDARD_SHAPE);
});

it("标准2 不按 parent：L1 的 parent 改成没有、W1 的 parent 改成 S、S 的 parent 改成没有，层次跟第 1 条一样", async () => {
  const specs = withChanges(standardSet(), {
    L1: { parent: null },
    W1: { parent: IDS.S },
    S: { parent: null },
  });
  await show(specs);
  expect(...shapeOf(PROJECT_A, specs)).toEqual(STANDARD_SHAPE);
});

it("标准3 缺层：去掉 Q → S 在第 1 层，其余跟着上移一层", async () => {
  const specs = withoutKeys(standardSet(), "Q");
  await show(specs);
  expect(...shapeOf(PROJECT_A, specs)).toEqual(teamShape({ q: false, s: true }));
});

it("标准3 缺层：去掉 S → 组行挂在 Q 下面", async () => {
  const specs = withoutKeys(standardSet(), "S");
  await show(specs);
  expect(...shapeOf(PROJECT_A, specs)).toEqual(teamShape({ q: true, s: false }));
});

it("标准3 缺层：Q、S 都去掉 → 组行在第 1 层", async () => {
  const specs = withoutKeys(standardSet(), "Q", "S");
  await show(specs);
  expect(...shapeOf(PROJECT_A, specs)).toEqual(teamShape({ q: false, s: false }));
});

it("标准3 缺层：去掉 L1 → W1、R1、V1 直接挂在组行 g1 下面", async () => {
  const specs = withoutKeys(standardSet(), "L1");
  await show(specs);
  expect(...shapeOf(PROJECT_A, specs)).toEqual(teamShape({ q: true, s: true, leadless: ["g1"] }));
});

async function expandAllPlainToggles(): Promise<void> {
  const user = userEvent.setup();
  const sidebar = screen.getByTestId("sidebar-project-list");
  for (let round = 0; round < 10; round += 1) {
    const closed = within(sidebar).queryAllByTestId(/^plain-terminals-toggle-/u).filter((b) => b.getAttribute("aria-expanded") !== "true");
    const first = closed[0];
    if (first === undefined) return;
    await user.click(first);
  }
}

it("标准4 底座不显示：标准一套加普通终端 Y(parent 是 B)，左栏找不到 B（展开所有普通终端也找不到），普通终端个数不算 B，Y 照收起规则在最上层", async () => {
  const specs = [...standardSet(), spec("Y", "m1:t30", { ai: false, parent: IDS.B, name: "plain-y" })];
  await show(specs);
  const sidebar = screen.getByTestId("sidebar-project-list");
  const rootToggle = within(sidebar).getByTestId(`plain-terminals-toggle-${PROJECT_A}`);
  expect(rootToggle.textContent, "最上层收起的普通终端只算 Y 一个").toContain(t("zh-CN", "board.plain_terminals_toggle", { count: 1 }));
  expect(...shapeOf(PROJECT_A, specs)).toEqual({ ...STANDARD_SHAPE, "toggle@project": [1, null] });

  await expandAllPlainToggles();
  expect(...shapeOf(PROJECT_A, specs)).toEqual({ ...STANDARD_SHAPE, "toggle@project": [1, null], "plain-y": [1, null] });
  expect(sidebar.querySelector(`[data-terminal-id="${IDS.B}"]`), "展开后也没有 B 的行").toBeNull();
  expect(sidebar.textContent, "左栏任何地方都没有 B 的名字").not.toContain("pipe-base");
});

it("标准4 底座不显示：只有普通终端的项目里，底座 B2 不显示、不算进普通终端个数，挂在 B2 下的 Z 在最上层", async () => {
  const specs = [
    spec("B2", "m1:t40", { ai: false, role: "base", name: "pipe-base-two", projectId: PROJECT_P }),
    spec("Z", "m1:t41", { ai: false, parent: "m1:t40", name: "plain-z", projectId: PROJECT_P }),
  ];
  await show(specs, [PROJECT_P]);
  const section = sidebarSection(PROJECT_P);
  expect(within(section).getByTestId(`plain-terminals-toggle-${PROJECT_P}`).textContent).toContain(t("zh-CN", "board.plain_terminals_toggle", { count: 1 }));
  expect(section.textContent, "项目行上的普通终端个数不算 B2").not.toContain(t("zh-CN", "board.project_terminal_count", { count: 2 }));
  await expandAllPlainToggles();
  expect(...shapeOf(PROJECT_P, specs)).toEqual({ "toggle@project": [1, null], "plain-z": [1, null] });
  expect(screen.getByTestId("sidebar-project-list").textContent).not.toContain("pipe-base-two");
});

it("标准5 没标签照旧：没有 role（含只有 group 没有 role）、role 不在表里（researcher）、负责人缺 group 的终端都照 parent 挂", async () => {
  const specs = [
    ...standardSet(),
    spec("RS", "m1:t50", { role: "researcher", parent: IDS.Q }),
    spec("LX", "m1:t51", { role: "lead", parent: IDS.W2 }),
    spec("GX", "m1:t53", { group: "g1", parent: IDS.R2 }),
    spec("NX", "m1:t54", {}),
  ];
  await show(specs);
  expect(...shapeOf(PROJECT_A, specs)).toEqual({
    ...STANDARD_SHAPE,
    "agent-rs": [2, "agent-q"],
    "agent-lx": [6, "agent-w2"],
    "agent-gx": [6, "agent-r2"],
    "agent-nx": [1, null],
  });
});

it("标准6 两个项目分开：项目 P 只有组 g3（负责人加工人），A 照标准一套 → g3 的组行在 P 里第 1 层，不挂到 A 的调度下面", async () => {
  const specs = [
    ...standardSet(),
    spec("L3", "m1:t60", { role: "lead", group: "g3", projectId: PROJECT_P }),
    spec("W3", "m1:t61", { role: "worker", group: "g3", parent: "m1:t60", projectId: PROJECT_P }),
  ];
  await show(specs, [PROJECT_A, PROJECT_P]);
  expect(...shapeOf(PROJECT_P, specs)).toEqual({
    "group:g3": [1, null],
    "agent-l3": [2, "group:g3"],
    "agent-w3": [3, "agent-l3"],
  });
  expect(...shapeOf(PROJECT_A, specs)).toEqual(STANDARD_SHAPE);
});
