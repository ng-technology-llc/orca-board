import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import {
  COLLAPSED,
  expandedView,
  nextFrames,
  projectView,
  readSidebar,
  shownAddresses,
  type ProjectView,
} from "./board-project-rows-sidebar-test-fixture.ts";
import {
  ALL_PROJECTS,
  ALPHA,
  BETA,
  GAMMA,
  addressesOf,
  toggleOf,
  withRowsBoard,
  type RowsBoard,
  type RowsProject,
} from "./board-project-rows-test-fixture.ts";

// #457 验收标准 2、4、5（真浏览器 + 假 herdr-core，1280px 宽）。造的看板和找法约定见 board-project-rows-test-fixture.ts：
//   甲 alpha-repo（t1 alpha-lead、t2 alpha-ask 等你、t3 普通终端）、乙 beta-repo（t4–t6 三个 AI）、丙 gamma-repo（t7、t8 普通终端）。
// 「点开」= 项目行的开关 aria-expanded=true 且项目块里除项目行外有东西看得见（它的树）；
// 「收起」= aria-expanded=false 且项目块里除项目行外什么都看不见。

const MAX_TABS = 60;
const STEADY_LOOKS = 4;

type Views = Record<RowsProject, ProjectView>;

async function viewsOf(board: RowsBoard, projects: readonly RowsProject[]): Promise<Partial<Views>> {
  const state = await readSidebar(board.page);
  return Object.fromEntries(projects.map((project) => [project, projectView(state, board.projectId(project), project)]));
}

// 新数据到了以后，隔几帧连着看几次都还是这个样子（防止画完以后又被自动点开或收起）。
async function expectSteady(page: Page, read: () => Promise<unknown>, expected: unknown, message: string): Promise<void> {
  for (let i = 0; i < STEADY_LOOKS; i += 1) {
    await nextFrames(page);
    expect(await read(), `${message}（第 ${String(i + 1)} 次看）`).toEqual(expected);
  }
}

it("#457 标准 2 默认收起、点开收起：打开甲里 alpha-lead 的对话后，乙、丙的 AI 行和终端行都不在左栏显示；点乙的项目行后显示出来，再点又收起", async () => {
  await withRowsBoard({ openByName: "alpha-lead" }, async (board) => {
    const hiddenOnes = [...addressesOf(BETA), ...addressesOf(GAMMA)];
    const read = async (): Promise<unknown> => {
      const state = await readSidebar(board.page);
      return {
        ...(await viewsOf(board, [BETA, GAMMA])),
        betaGammaRowsShown: shownAddresses(state).filter((address) => hiddenOnes.includes(address)),
      };
    };
    await expect.poll(read, { message: "默认：乙、丙收起，左栏里看不到 t4–t8 任何一行", timeout: 5_000 })
      .toEqual({ [BETA]: COLLAPSED, [GAMMA]: COLLAPSED, betaGammaRowsShown: [] });

    await (await toggleOf(board.projectRow(BETA))).click();
    await expect.poll(async () => viewsOf(board, [BETA, GAMMA]), { message: "点乙的项目行后：乙点开、三个 AI 行看得见；丙仍收起", timeout: 5_000 })
      .toEqual({ [BETA]: expandedView(BETA), [GAMMA]: COLLAPSED });

    await (await toggleOf(board.projectRow(BETA))).click();
    await expect.poll(read, { message: "再点乙的项目行：乙又收起，t4–t8 都看不到", timeout: 5_000 })
      .toEqual({ [BETA]: COLLAPSED, [GAMMA]: COLLAPSED, betaGammaRowsShown: [] });
  });
});

it("#457 标准 4 数据更新不乱：点开乙、收起甲之后，AI 换状态（看板收到新数据，含项目重新排序），乙仍点开、甲仍收起", async () => {
  await withRowsBoard({ openByName: "alpha-lead" }, async (board) => {
    await (await toggleOf(board.projectRow(BETA))).click();
    await expect.poll(async () => (await viewsOf(board, [BETA]))[BETA], { message: "乙已点开", timeout: 5_000 }).toEqual(expandedView(BETA));
    const alphaToggle = await toggleOf(board.projectRow(ALPHA));
    if ((await alphaToggle.getAttribute("aria-expanded")) === "true") await alphaToggle.click();
    const wanted = { [ALPHA]: COLLAPSED, [BETA]: expandedView(BETA) };
    const read = async (): Promise<unknown> => viewsOf(board, [ALPHA, BETA]);
    await expect.poll(read, { message: "开始前：甲收起、乙点开", timeout: 5_000 }).toEqual(wanted);

    const marksOf = async (project: RowsProject): Promise<number> => {
      const state = await readSidebar(board.page);
      return state.projectRows.filter((row) => row.id === board.projectId(project)).flatMap((row) => row.marks).length;
    };

    await board.setStatus("t4", "blocked");
    await expect.poll(async () => marksOf(BETA), { message: "看板收到新数据：beta-one 变成等你，乙的项目行出现等你标记", timeout: 5_000 }).toBe(1);
    await expectSteady(board.page, read, wanted, "beta-one 变成等你以后：甲仍收起、乙仍点开");

    await board.setStatus("t2", "working");
    await expect.poll(async () => marksOf(ALPHA), { message: "看板收到新数据：alpha-ask 不再等你，甲的等你标记消失", timeout: 5_000 }).toBe(0);
    await expectSteady(board.page, read, wanted, "alpha-ask 不再等你以后：甲仍收起、乙仍点开");
  });
});

function mismatches(views: Partial<Views>): string[] {
  return Object.entries(views).flatMap(([project, view]) => {
    if (view.open !== "true" && view.open !== "false") return [`${project} 的 aria-expanded 是 ${String(view.open)}`];
    const open = view.open === "true";
    return open === view.contentShown ? [] : [`${project}：aria-expanded=${view.open}，但树${view.contentShown ? "看得见" : "看不见"}`];
  });
}

async function tabToProjectRow(page: Page): Promise<string | null> {
  await page.evaluate("document.activeElement instanceof HTMLElement && document.activeElement.blur()");
  for (let i = 0; i < MAX_TABS; i += 1) {
    await page.keyboard.press("Tab");
    const { focusedRowId } = await readSidebar(page);
    if (focusedRowId !== null) return focusedRowId;
  }
  return null;
}

it("#457 标准 5 键盘和读屏：Tab 能到项目行，回车、空格都能点开收起；项目行的 aria-expanded 跟实际一致", async () => {
  await withRowsBoard({ openByName: "alpha-lead" }, async (board) => {
    const { page } = board;
    await expect.poll(async () => mismatches(await viewsOf(board, ALL_PROJECTS)), {
      message: "打开对话后，每个项目行的 aria-expanded 跟它的树看不看得见一致", timeout: 5_000,
    }).toEqual([]);

    const focusedId = await tabToProjectRow(page);
    expect(focusedId, `从页面开头按 Tab（最多 ${String(MAX_TABS)} 次）能停在左栏某个项目行的开关上`).not.toBeNull();
    const project = ALL_PROJECTS.find((name) => board.projectId(name) === focusedId);
    if (project === undefined) throw new Error(`Tab 停在的项目行 ${String(focusedId)} 不是甲乙丙之一`);
    const before = (await viewsOf(board, [project]))[project];
    const flipped = before?.open === "true" ? "false" : "true";

    const openState = async (): Promise<unknown> => {
      const views = await viewsOf(board, ALL_PROJECTS);
      return { open: views[project]?.open, mismatches: mismatches(views) };
    };
    await page.keyboard.press("Enter");
    await expect.poll(openState, { message: `在 ${project} 的项目行上按回车：aria-expanded 变成 ${flipped}，树跟着显示或收起`, timeout: 5_000 })
      .toEqual({ open: flipped, mismatches: [] });
    await page.keyboard.press(" ");
    await expect.poll(openState, { message: `再按空格：aria-expanded 变回 ${String(before?.open)}，树跟着变回去`, timeout: 5_000 })
      .toEqual({ open: before?.open, mismatches: [] });
  });
});
