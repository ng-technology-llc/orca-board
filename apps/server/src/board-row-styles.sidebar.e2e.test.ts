import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import { setSidebarWidth } from "./board-status-dots-measure-test-fixture.ts";
import { readSidebarLook, readSidebarProjectFrames, readTokens, type RowLook } from "./board-row-styles-measure-test-fixture.ts";
import { lineCrossings } from "./board-row-styles-pixels-test-fixture.ts";
import { LOCAL_PROJECT, withRowStylesBoard } from "./board-row-styles-test-fixture.ts";

// #399 验收标准 1、2、3：左栏的项目和行。在真浏览器里打开看板（1280×800），点「空着」的 quiet-ai 打开左栏，
// 收起的地方都点开，鼠标停在右下角，再从页面外面量：算出来的边框、圆角、底色，以及截图里画出来的树竖线。
// 造的快照见 board-row-styles-test-fixture.ts 开头；怎么找元素见 board-row-styles-measure-test-fixture.ts 开头。
//
// 左栏 demo-repo 里从上到下（彩点和树线按现在的分法）：
//   broken-ai · lead-ai · ├ busy-ai · │ └ deep-ai（第 3 层）· ├ reply-ai · ├ 普通终端（1）折叠行 · └ child-shell
//   · quiet-ai（选中）· silent-ai · 普通终端（1）项目根折叠行 · root-shell
// 树竖线从上一行穿到下一行的相邻两行：busy-ai→deep-ai、deep-ai→reply-ai、reply-ai→折叠行、折叠行→child-shell，共 4 处。
const OPEN_BY = "quiet-ai";
const MIN_LINE_CROSSINGS = 4;
const MAX_ROW_HEIGHT_PX = 24;

const radiusOk = (radii: readonly number[] | null, want: number): boolean => radii !== null && radii.length === 4 && radii.every((r) => Math.abs(r - want) < 0.01);

it("#399 标准 1 左栏无卡套卡：左栏里每个项目的容器（及包住它所有行的外层）边框宽 0、没有圆角", async () => {
  await withRowStylesBoard({ locales: ["zh-CN"] }, async (board) => {
    await board.open(OPEN_BY);
    const frames = await readSidebarProjectFrames(board.page);
    expect(frames.map((f) => f.project).sort(), "左栏里三个项目都在（各带 data-project-name）").toEqual([LOCAL_PROJECT, "offline-repo", "remote-repo"]);
    expect(Object.fromEntries(frames.map((f) => [f.project, f.problems])), "每个项目的容器没有边框、没有圆角（列出的是量到的边框和圆角）")
      .toEqual(Object.fromEntries(frames.map((f) => [f.project, []])));
  });
});

it("#399 标准 2 左栏无横线：同一项目里每一行（AI 行、普通终端行、折叠行）上下边框宽 0；普通终端的折叠行和行背景跟左栏底相同", async () => {
  await withRowStylesBoard({ locales: ["zh-CN"] }, async (board) => {
    await board.open(OPEN_BY);
    const look = await readSidebarLook(board.page);
    const lines = Object.fromEntries(look.rows.filter((r) => r.lines.length > 0).map((r) => [`${r.project ?? "?"} / ${r.name}`, r.lines]));
    expect(lines, "左栏没有一行带上边框或下边框（列出的是带横线的行和量到的边框）").toEqual({});

    const plainRows = look.rows.filter((r) => r.isToggle || ["child-shell", "root-shell", "offline-shell"].includes(r.name));
    expect(plainRows.filter((r) => r.isToggle).length, "三个普通终端折叠行都在左栏里").toBe(3);
    const offBackground = Object.fromEntries(plainRows.filter((r) => r.background !== look.background).map((r) => [`${r.project ?? "?"} / ${r.name}`, r.background]));
    expect(offBackground, `普通终端的折叠行和行背景跟左栏底（${look.background}）相同（列出的是不同的行和它的背景）`).toEqual({});
  });
});

async function crossingsOf(page: Page, rows: readonly RowLook[]): Promise<{ pairs: number; gaps: Record<string, number> }> {
  let pairs = 0;
  const gaps: Record<string, number> = {};
  for (let i = 0; i + 1 < rows.length; i += 1) {
    const [upper, lower] = [rows[i], rows[i + 1]];
    if (upper === undefined || lower === undefined || upper.project !== lower.project || upper.selected || lower.selected) continue;
    const crossings = await lineCrossings(page, upper, lower);
    if (crossings.length > 0) pairs += 1;
    for (const c of crossings) gaps[`${upper.name} → ${lower.name} @x=${String(c.x)}`] = c.gapPx;
  }
  return { pairs, gaps };
}

it("#399 标准 2 树线连续：上一行的树竖线下端和下一行的树竖线上端相差不超过 1px（按截图量）", async () => {
  await withRowStylesBoard({ locales: ["zh-CN"] }, async (board) => {
    await board.open(OPEN_BY);
    const look = await readSidebarLook(board.page);
    const { pairs, gaps } = await crossingsOf(board.page, look.rows.filter((r) => r.project === LOCAL_PROJECT));
    expect(pairs, `demo-repo 里树竖线从上一行穿到下一行的相邻两行至少 ${String(MIN_LINE_CROSSINGS)} 处（量到：${JSON.stringify(gaps)}）`).toBeGreaterThanOrEqual(MIN_LINE_CROSSINGS);
    const broken = Object.fromEntries(Object.entries(gaps).filter(([, gap]) => gap > 1));
    expect(broken, "每条穿过上一行的树竖线接到下一行时断开不超过 1px（列出的是断开的像素数）").toEqual({});
  });
});

it("#399 标准 3 悬停和选中：左栏 AI 行、普通终端行、折叠行悬停时有底色且圆角等于 --radius-sm；选中的 AI 行和普通终端行有底色、圆角等于 --radius-sm，跟普通行底色不同", async () => {
  await withRowStylesBoard({ locales: ["zh-CN"] }, async (board) => {
    await board.open(OPEN_BY);
    const { page } = board;
    const { radiusSm } = await readTokens(page);
    const rowNamed = async (name: string): Promise<RowLook | undefined> => (await readSidebarLook(page)).rows.find((r) => r.name === name);
    const before = await readSidebarLook(page);
    const resting = before.rows.find((r) => r.name === "silent-ai");
    const restingToggle = before.rows.find((r) => r.isToggle && r.level === 1 && r.project === LOCAL_PROJECT);

    for (const target of [before.rows.find((r) => r.name === "broken-ai"), before.rows.find((r) => r.name === "root-shell"), restingToggle]) {
      expect(target, "要悬停的行在左栏里").toBeDefined();
      if (target === undefined) continue;
      await page.mouse.move(target.left + target.width / 2, target.top + target.height / 2);
      await expect.poll(async () => {
        const now = (await readSidebarLook(page)).rows.find((r) => r.top === target.top);
        return { 悬停后底色变了: now !== undefined && now.background !== target.background, 圆角等于radiusSm: radiusOk(now?.backgroundRadii ?? null, radiusSm), 量到: now };
      }, { message: `悬停「${target.name}」：有底色（跟悬停前 ${target.background} 不同），画底色的元素四角圆角都等于 --radius-sm（${String(radiusSm)}px）`, timeout: 2_000 })
        .toMatchObject({ 悬停后底色变了: true, 圆角等于radiusSm: true });
      await board.parkMouse();
    }

    const selectedAi = await rowNamed(OPEN_BY);
    expect({ 选中: selectedAi?.selected, 圆角等于radiusSm: radiusOk(selectedAi?.backgroundRadii ?? null, radiusSm), 底色跟普通行不同: selectedAi?.background !== resting?.background, 选中行: selectedAi, 普通行: resting },
      `选中的 AI 行 ${OPEN_BY}：有底色，四角圆角等于 --radius-sm（${String(radiusSm)}px），底色跟普通行 silent-ai 不同`).toMatchObject({ 选中: true, 圆角等于radiusSm: true, 底色跟普通行不同: true });

    await board.open("root-shell");
    await expect.poll(async () => {
      const row = await rowNamed("root-shell");
      return { 选中: row?.selected, 圆角等于radiusSm: radiusOk(row?.backgroundRadii ?? null, radiusSm), 底色跟普通行不同: row?.background !== resting?.background, 选中行: row };
    }, { message: `选中的普通终端行 root-shell：有底色，四角圆角等于 --radius-sm（${String(radiusSm)}px），底色跟普通行不同`, timeout: 3_000 })
      .toMatchObject({ 选中: true, 圆角等于radiusSm: true, 底色跟普通行不同: true });
  });
});

it("#399 标准 3 行高照旧：左栏 300px、360px 宽时，第 3 层的行（deep-ai）高度不超过 24px", async () => {
  await withRowStylesBoard({ locales: ["zh-CN"] }, async (board) => {
    await board.open(OPEN_BY);
    const heights: Record<string, unknown> = {};
    for (const width of [300, 360]) {
      await setSidebarWidth(board.page, width);
      const deep = (await readSidebarLook(board.page)).rows.find((r) => r.name === "deep-ai");
      heights[`${String(width)}px`] = { 层级: deep?.level, 不超过24px: deep !== undefined && deep.height <= MAX_ROW_HEIGHT_PX, 行高: deep?.height };
    }
    expect(heights, "两种宽度下 deep-ai 都在第 3 层、行高不超过 24px").toMatchObject({
      "300px": { 层级: 3, 不超过24px: true },
      "360px": { 层级: 3, 不超过24px: true },
    });
  });
});
