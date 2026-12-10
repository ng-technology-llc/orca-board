import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import { z } from "zod";
import { setSidebarWidth } from "./board-status-dots-measure-test-fixture.ts";
import { terminalId, withDotBoard, type DotTerminal } from "./board-status-dots-test-fixture.ts";

// #386 审查第 2 轮：300px 左栏里 unseen 彩点绝对定位生效——完整落在本行内、与别行彩点对齐、
// 不比别行多占名字槽宽度、行按钮占满整行宽、且点行最右侧内边距照旧打开该行。
const NAME_SUFFIX = "-agent-with-consistent-width";
const TERMINALS: readonly DotTerminal[] = [
  { address: "t1", name: "quiet-lead", status: "idle" },
  { address: "t2", name: `alpha${NAME_SUFFIX}`, status: "working" },
  { address: "t3", name: `bravo${NAME_SUFFIX}`, status: "done" },
  { address: "t4", name: `delta${NAME_SUFFIX}`, status: "idle" },
];

const BoxSchema = z.object({ left: z.number(), top: z.number(), right: z.number(), bottom: z.number(), width: z.number(), height: z.number() });
const GeometrySchema = z.object({
  row: BoxSchema,
  button: BoxSchema,
  slot: BoxSchema,
  dot: BoxSchema,
});
type RowGeometry = z.infer<typeof GeometrySchema>;

async function readRowGeometry(page: Page, address: string): Promise<RowGeometry> {
  const id = terminalId(address);
  const raw: unknown = await page.evaluate(`(() => {
    const row = document.querySelector('aside.board-sidebar [role="treeitem"][data-terminal-id="${id}"]');
    if (row === null) throw new Error("missing row ${id}");
    const button = row.querySelector("button.agent-row");
    const slot = row.querySelector(".agent-name-content");
    const dot = row.querySelector("[data-status-dot]");
    if (button === null || slot === null || dot === null) throw new Error("missing row parts for ${id}");
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    return { row: box(row), button: box(button), slot: box(slot), dot: box(dot) };
  })()`);
  return GeometrySchema.parse(raw);
}

function assertOverlayAligned(unseen: RowGeometry, ref: RowGeometry): void {
  expect(unseen.dot.top, "unseen 彩点不往上伸出本行").toBeGreaterThanOrEqual(unseen.row.top - 0.5);
  expect(unseen.dot.bottom, "unseen 彩点不往下伸出本行").toBeLessThanOrEqual(unseen.row.bottom + 0.5);
  expect(Math.abs(unseen.dot.left - ref.dot.left), "unseen 彩点水平位置与别行对齐").toBeLessThanOrEqual(0.5);
  expect(Math.abs(unseen.dot.width - ref.dot.width), "unseen 彩点宽度与别行一致").toBeLessThanOrEqual(0.5);
  expect(Math.abs(unseen.slot.width - ref.slot.width), "unseen 名字槽不比别行窄").toBeLessThanOrEqual(0.5);
  expect(Math.abs(unseen.button.width - ref.button.width), "unseen 行按钮与别行同宽（占满整行）").toBeLessThanOrEqual(0.5);
  expect(Math.abs(unseen.button.width - unseen.row.width), "unseen 行按钮占满整行宽").toBeLessThanOrEqual(0.5);
}

it("#386 unseen 彩点绝对定位：完整落在本行内、与别行对齐、不挤窄名字，点右侧内边距打开该行", async () => {
  await withDotBoard(TERMINALS, { locales: ["zh-CN"], openByName: "quiet-lead" }, async (board) => {
    const { page } = board;
    await expect.poll(async () => page.locator('aside.board-sidebar [role="treeitem"][data-terminal-id]').count(), {
      message: "左栏 4 行都在", timeout: 5_000,
    }).toBe(TERMINALS.length);

    await setSidebarWidth(page, 300);
    const working = await readRowGeometry(page, "t2");
    const unseen = await readRowGeometry(page, "t3");
    const seen = await readRowGeometry(page, "t4");
    assertOverlayAligned(unseen, working);
    assertOverlayAligned(unseen, seen);

    // 点上一行右侧下半部不会误触下一行 unseen 彩点（而是打开上一行 working）
    await page.mouse.click(working.row.right - 12, working.row.bottom - 2);
    await expect.poll(() => board.markReadCalls(), { message: "点上一行右侧不会误标下一行看过", timeout: 2_000 }).toEqual([]);
    await expect.poll(() => page.getByTestId("conversation-view").getByRole("heading", { level: 2 }).first().textContent(), {
      message: "点上一行右侧照旧打开上一行", timeout: 3_000,
    }).toBe(TERMINALS[1]?.name);

    // 点 unseen 行最右侧 8px 内边距（彩点按钮右侧之外）照旧打开 unseen 行
    await page.mouse.click(unseen.row.right - 3, unseen.row.top + unseen.row.height / 2);
    await expect.poll(() => page.getByTestId("conversation-view").getByRole("heading", { level: 2 }).first().textContent(), {
      message: "点 unseen 行右侧内边距照旧打开该行", timeout: 3_000,
    }).toBe(TERMINALS[2]?.name);
  });
});
