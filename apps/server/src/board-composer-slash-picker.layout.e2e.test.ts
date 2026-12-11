import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import { z } from "zod";
import { settleFrames } from "./board-composer-test-fixture.ts";
import {
  commandList,
  readOptions,
  readPickerGeometry,
  typeInComposer,
} from "./board-composer-slash-picker-page-test-fixture.ts";
import {
  manyCommands,
  withPickerBoard,
} from "./board-composer-slash-picker-test-fixture.ts";

// #450 验收标准第 8 条：位置。清单回 40 条（多于 8 条）。「列表」是从 listbox 往外、不含发话框的最外一层画出来的框；
// 「发话框」是 #401 的胶囊；「消息列表」是已有的 conversation-scroll。
const WIDE = { width: 1440, height: 900 } as const;
const NARROW = { width: 360, height: 740 } as const;
const MANY = manyCommands(40);
const NAMES = MANY.map((c) => c.name);
const EDGE_PX = 1;
const PAST_EIGHTH = 11; // 第 12 条（下标 11），在第 9 条以后

async function openList(page: Page): Promise<void> {
  await typeInComposer(page, "/");
  await commandList(page).waitFor({ state: "visible" });
  await page.getByRole("option").filter({ hasText: "/skill-01" }).first().waitFor({ state: "visible" });
}

it("验收 8 位置：列表出现前后消息列表的高度和位置不变，列表左右边跟发话框对齐", async () => {
  await withPickerBoard({ viewport: WIDE, answer: () => ({ commands: MANY }) }, async ({ page }) => {
    const before = (await page.getByTestId("conversation-scroll").boundingBox()) ?? { x: NaN, y: NaN, width: NaN, height: NaN };
    await openList(page);
    const g = await readPickerGeometry(page);
    expect.soft(g.messages.top, "消息列表上沿不变").toBeCloseTo(before.y, 0);
    expect.soft(g.messages.left, "消息列表左沿不变").toBeCloseTo(before.x, 0);
    expect.soft(g.messages.height, "消息列表高度不变（列表浮在上面，不把它往上推）").toBeCloseTo(before.height, 0);
    expect.soft(g.messages.width, "消息列表宽度不变").toBeCloseTo(before.width, 0);
    expect.soft(Math.abs(g.panel.left - g.capsule.left), `列表左边跟发话框对齐（列表 ${String(g.panel.left)}，发话框 ${String(g.capsule.left)}）`).toBeLessThanOrEqual(EDGE_PX);
    expect.soft(Math.abs(g.panel.right - g.capsule.right), `列表右边跟发话框对齐（列表 ${String(g.panel.right)}，发话框 ${String(g.capsule.right)}）`).toBeLessThanOrEqual(EDGE_PX);
  });
});

it("验收 8 滚动：条目多于 8 条时列表有滚动条，按方向键往下移到第 9 条以后，高亮的那条在列表可见范围里", async () => {
  await withPickerBoard({ viewport: WIDE, answer: () => ({ commands: MANY }) }, async ({ page }) => {
    await openList(page);
    const opened = await readPickerGeometry(page);
    expect(opened.scroller, "40 条时列表里有一层能滚动（overflow-y 为 auto/scroll 且内容比可见高度高）").not.toBeNull();

    for (let guard = 0; guard < PAST_EIGHTH + 3; guard += 1) {
      if ((await readOptions(page, NAMES)).highlightedIndex >= PAST_EIGHTH) break;
      await page.keyboard.press("ArrowDown");
    }
    const { options, highlightedIndex } = await readOptions(page, NAMES);
    expect(highlightedIndex, `按↓能把高亮移到第 9 条以后（现在第 ${String(highlightedIndex + 1)} 条：${options[highlightedIndex]?.name ?? "无"}）`).toBeGreaterThanOrEqual(PAST_EIGHTH);

    await expect.poll(async () => {
      const g = await readPickerGeometry(page);
      if (g.scroller === null || g.highlighted === null) return "没有滚动层或没有高亮";
      const inside = g.highlighted.top >= g.scroller.top - EDGE_PX && g.highlighted.bottom <= g.scroller.bottom + EDGE_PX;
      return inside ? "在可见范围里" : `高亮 ${String(g.highlighted.top)}–${String(g.highlighted.bottom)}，可见 ${String(g.scroller.top)}–${String(g.scroller.bottom)}`;
    }, { message: "高亮的那条自动滚进列表可见范围", timeout: 2_000 }).toBe("在可见范围里");
  });
});

it("验收 8 窄屏：360 像素宽时列表不超出屏幕", async () => {
  await withPickerBoard({ viewport: NARROW, answer: () => ({ commands: MANY }) }, async ({ page }) => {
    await openList(page);
    await settleFrames(page);
    const g = await readPickerGeometry(page);
    expect.soft(g.panel.left, "列表左沿不超出屏幕").toBeGreaterThanOrEqual(-0.5);
    expect.soft(g.panel.right, "列表右沿不超出屏幕").toBeLessThanOrEqual(NARROW.width + 0.5);
    expect.soft(g.panel.top, "列表上沿不超出屏幕").toBeGreaterThanOrEqual(-0.5);
    expect.soft(g.panel.bottom, "列表下沿不超出屏幕").toBeLessThanOrEqual(NARROW.height + 0.5);
    const overflow = z.number().parse(await page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth"));
    expect.soft(overflow, "整页没有横向溢出").toBeLessThanOrEqual(1);
  });
});
