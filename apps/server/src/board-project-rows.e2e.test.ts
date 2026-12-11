import { expect, it } from "vitest";
import {
  COLLAPSED,
  expandedView,
  hasNumber,
  projectView,
  readSidebar,
  rowsOf,
  type SidebarState,
} from "./board-project-rows-sidebar-test-fixture.ts";
import {
  ALL_PROJECTS,
  ALPHA,
  BETA,
  GAMMA,
  withRowsBoard,
  type BoardLocale,
  type RowsBoard,
  type RowsProject,
} from "./board-project-rows-test-fixture.ts";

// #457 验收标准 1、3、7（真浏览器 + 假 herdr-core，1280px 宽，打开一个 AI 的对话后量左栏）。
// 造的看板（见 board-project-rows-test-fixture.ts，找法约定也写在那里；左栏怎么读见 board-project-rows-sidebar-test-fixture.ts）：
//   甲 alpha-repo：alpha-lead 空着、alpha-ask 等你（2 个 AI，1 个等你），另有普通终端 alpha-shell；
//   乙 beta-repo：beta-one、beta-two、beta-three 三个 AI，都不等你；
//   丙 gamma-repo：只有普通终端 gamma-shell-a、gamma-shell-b（2 个）。

interface RowSummary {
  readonly rows: number;
  readonly oneLine: boolean | string;
  readonly hasName: boolean | string;
  readonly count: number | string;
  readonly waiting: number | string | null;
}

// 显示对了就是期望的值，不对就原样给出看到的东西，便于看出显示了什么。
function summarizeRow(state: SidebarState, projectId: string, project: RowsProject, count: number, waiting: number | null): RowSummary {
  const rows = rowsOf(state, projectId);
  const row = rows[0];
  if (rows.length !== 1 || row === undefined) return { rows: rows.length, oneLine: "-", hasName: "-", count: "-", waiting: "-" };
  const shownMarks = row.marks;
  let seenWaiting: number | string | null = null;
  if (shownMarks.length > 0) {
    const mark = shownMarks[0];
    seenWaiting = shownMarks.length === 1 && mark !== undefined && mark.inRow && waiting !== null && hasNumber(mark.text, waiting)
      ? waiting
      : JSON.stringify(shownMarks);
  }
  return {
    rows: rows.length,
    oneLine: !row.shown ? "项目行看不见" : row.singleLine ? true : `折成多行：${row.text}`,
    hasName: row.text.includes(project) ? true : row.text,
    count: hasNumber(row.textOutsideMark, count) ? count : row.textOutsideMark,
    waiting: seenWaiting,
  };
}

it("#457 标准 1 一个项目一行：甲乙丙在左栏各恰好一行，行上有项目名和 AI 数（丙是终端数）；甲的行上等你 1 个、乙丙没有等你数；甲排第一", async () => {
  await withRowsBoard({ openByName: "alpha-lead" }, async ({ page, projectId }: RowsBoard) => {
    const expected: Record<RowsProject, RowSummary> = {
      [ALPHA]: { rows: 1, oneLine: true, hasName: true, count: 2, waiting: 1 },
      [BETA]: { rows: 1, oneLine: true, hasName: true, count: 3, waiting: null },
      [GAMMA]: { rows: 1, oneLine: true, hasName: true, count: 2, waiting: null },
    };
    const summaries = async (): Promise<Record<string, RowSummary>> => {
      const state = await readSidebar(page);
      return {
        [ALPHA]: summarizeRow(state, projectId(ALPHA), ALPHA, 2, 1),
        [BETA]: summarizeRow(state, projectId(BETA), BETA, 3, null),
        [GAMMA]: summarizeRow(state, projectId(GAMMA), GAMMA, 2, null),
      };
    };
    await expect.poll(summaries, {
      message: "每个项目恰好一个项目行（data-testid=project-row-<项目 id>），一行显示完；行上有名字、AI 数（丙是终端数）；等你数只在甲的行上、是 1",
      timeout: 5_000,
    }).toEqual(expected);

    const state = await readSidebar(page);
    expect(state.projectRows.map((row) => row.id).sort(), "左栏只有这三个项目行").toEqual(ALL_PROJECTS.map(projectId).sort());
    expect({ [BETA]: projectView(state, projectId(BETA), BETA), [GAMMA]: projectView(state, projectId(GAMMA), GAMMA) },
      "乙、丙（没打开对话的项目）在左栏只有项目行这一行：项目块里除了这一行，别的都看不见").toEqual({ [BETA]: COLLAPSED, [GAMMA]: COLLAPSED });
    const byTop = [...state.projectRows].sort((a, b) => a.top - b.top).map((row) => row.id);
    expect(byTop[0], "有 AI 等你的甲排第一").toBe(projectId(ALPHA));
  });
});

it("#457 标准 3 选中的看得见：打开乙里 beta-two 的对话后，乙是点开的，beta-two 的行是选中状态、在左栏里看得见", async () => {
  await withRowsBoard({ openByName: "beta-two" }, async ({ page, projectId }: RowsBoard) => {
    await expect.poll(async () => {
      const state = await readSidebar(page);
      const selected = state.terminals.filter((row) => row.selected);
      return {
        beta: projectView(state, projectId(BETA), BETA),
        selected: selected.map((row) => row.id),
        selectedShown: selected.map((row) => row.shown),
      };
    }, {
      message: "乙的项目行 aria-expanded=true、乙的 AI 行都看得见；左栏里 aria-selected=true 的只有 beta-two（m1:t5）这一行，它没被收起、没被滚出视野",
      timeout: 5_000,
    }).toEqual({ beta: expandedView(BETA), selected: ["m1:t5"], selectedShown: [true] });
  });
});

interface TabStripSummary {
  readonly tabLists: number;
  readonly tabs: readonly { readonly text: string; readonly selected: string | null; readonly shown: boolean; readonly disabled: boolean }[];
  readonly onlyTheTabs: boolean | string;
  readonly aboveProjectRows: boolean;
}

function tabPlaceholder(index: number): string {
  if (index === 0) return "(对话的词)";
  if (index === 1) return "(工单的词)";
  return "(CI的词)";
}

function summarizeTabs(state: SidebarState, locale: BoardLocale): TabStripSummary {
  const list = state.tabLists[0];
  if (state.tabLists.length !== 1 || list === undefined) return { tabLists: state.tabLists.length, tabs: [], onlyTheTabs: "-", aboveProjectRows: false };
  const firstRowTop = Math.min(...state.projectRows.map((row) => row.top));
  const joinedTexts = list.tabs.map((tab) => tab.text).join(" ");
  return {
    tabLists: 1,
    tabs: list.tabs.map((tab, index) => ({
      ...tab,
      text: tabLabelOk(locale, index, tab.text) ? tabPlaceholder(index) : tab.text,
    })),
    onlyTheTabs: list.focusables === 3 && list.text === joinedTexts ? true : `标签排里有 ${String(list.focusables)} 个能点的东西，文字「${list.text}」`,
    aboveProjectRows: state.projectRows.length > 0 && list.shown && list.bottom <= firstRowTop + 0.5,
  };
}

function tabLabelOk(locale: BoardLocale, index: number, text: string): boolean {
  if (locale === "zh-CN") {
    if (index === 0) return text === "对话";
    if (index === 1) return text === "工单";
    return index === 2 && text === "CI";
  }
  return text !== "对话" && text !== "工单" && /^[A-Za-z][A-Za-z -]*$/u.test(text);
}

it("#457 标准 7 标签排（按 #532、#546 第 1 条更新，真浏览器）：左栏顶上、项目行上面有一排标签，有「对话」「工单」「CI」（英文界面是英文词），默认「对话」选中，没有别的点不了的按钮", async () => {
  const checked: BoardLocale[] = [];
  for (const locale of ["zh-CN", "en"] as const) {
    await withRowsBoard({ locale, openByName: "alpha-lead" }, async ({ page }: RowsBoard) => {
      await expect.poll(async () => summarizeTabs(await readSidebar(page), locale), {
        message: `${locale}：左栏里一个 role=tablist，里面有「对话」「工单」「CI」三个 role=tab（默认第一个 aria-selected=true、其余 false，看得见、没禁用），在所有项目行上面`,
        timeout: 5_000,
      }).toEqual({
        tabLists: 1,
        tabs: [
          { text: "(对话的词)", selected: "true", shown: true, disabled: false },
          { text: "(工单的词)", selected: "false", shown: true, disabled: false },
          { text: "(CI的词)", selected: "false", shown: true, disabled: false },
        ],
        onlyTheTabs: true,
        aboveProjectRows: true,
      });
    });
    checked.push(locale);
  }
  expect(checked, "中英文界面都量过").toEqual(["zh-CN", "en"]);
});
