import { expect, it } from "vitest";
import {
  COLLAPSED,
  hasNumber,
  projectView,
  readSidebar,
  rowsOf,
} from "./board-project-rows-sidebar-test-fixture.ts";
import { ALPHA, toggleOf, withRowsBoard } from "./board-project-rows-test-fixture.ts";

// #457 验收标准 6（真浏览器 + 假 herdr-core，1280px 宽）。造的看板和找法约定见 board-project-rows-test-fixture.ts：
// 甲 alpha-repo 里 alpha-ask（t2）等你。打开乙里 beta-one 的对话、甲收起时，看甲的项目行上的 #431 等你标记
// （data-testid=project-waiting-mark-<项目 id>）；让 alpha-ask 不再等你后，标记消失。

it("#457 标准 6 等你标记：等你的 AI 在收起的项目里时，项目行上仍有 #431 的等你标记；那个 AI 不再等你后，标记消失", async () => {
  await withRowsBoard({ openByName: "beta-one" }, async (board) => {
    const alphaId = board.projectId(ALPHA);
    const alphaToggle = await toggleOf(board.projectRow(ALPHA));
    if ((await alphaToggle.getAttribute("aria-expanded")) === "true") await alphaToggle.click();
    await expect.poll(async () => projectView(await readSidebar(board.page), alphaId, ALPHA), {
      message: "前提：甲收起（alpha-ask 在收起的项目里）", timeout: 5_000,
    }).toEqual(COLLAPSED);

    const alphaMarks = async (): Promise<unknown> => {
      const state = await readSidebar(board.page);
      const rows = rowsOf(state, alphaId);
      const marks = rows.flatMap((row) => row.marks).map((mark) => ({ inRow: mark.inRow, count: hasNumber(mark.text, 1) ? 1 : mark.text }));
      return { projectRows: rows.length, marks };
    };
    await expect.poll(alphaMarks, { message: "甲收起时，甲的项目行上有一个看得见的等你标记，写着 1", timeout: 5_000 })
      .toEqual({ projectRows: 1, marks: [{ inRow: true, count: 1 }] });

    await board.setStatus("t2", "working");
    await expect.poll(alphaMarks, { message: "alpha-ask 不再等你后，甲的项目行还在，等你标记在左栏里看不到了", timeout: 5_000 })
      .toEqual({ projectRows: 1, marks: [] });
  });
});
