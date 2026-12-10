import type { Locator, Page } from "playwright-core";
import { expect, it } from "vitest";
import { z } from "zod";
import {
  boxOf,
  firstInMainArea,
  readLeftColumnBox,
  withShellBoard,
  type Box,
  type ShellTerminal,
} from "./board-shell-test-fixture.ts";

// #398 验收第 3 条：顶栏。宽屏没有横跨主区的顶栏，标题、连接状态、待回答入口、中英文按钮都在左栏里；
// 窄屏这四样在一行顶栏里；两种宽度下点待回答入口打开问题集中答、点中英文按钮换语言；中英文按钮平时背景透明。
// 四样东西按已有的 data-testid（connection-status、nav-questions-button、locale-toggle）和标题文字找，只认看得见的那个。
const TERMINALS: readonly ShellTerminal[] = [
  { address: "t1", name: "alpha-waiting", project: "alpha-repo", status: "blocked" },
  { address: "t2", name: "alpha-working", project: "alpha-repo", status: "working" },
  { address: "t3", name: "beta-idle", project: "beta-repo", status: "idle" },
];
const TITLE = { "zh-CN": "orca-board 看板", en: "orca-board" } as const;
type Lang = keyof typeof TITLE;

function topBarItems(page: Page, lang: Lang): Readonly<Record<string, Locator>> {
  return {
    标题: page.getByText(TITLE[lang], { exact: true }).filter({ visible: true }),
    连接状态: page.getByTestId("connection-status").filter({ visible: true }),
    待回答入口: page.getByTestId("nav-questions-button").filter({ visible: true }),
    中英文按钮: page.getByTestId("locale-toggle").filter({ visible: true }),
  };
}

async function itemBoxes(page: Page, lang: Lang): Promise<ReadonlyMap<string, Box>> {
  const boxes = new Map<string, Box>();
  for (const [label, locator] of Object.entries(topBarItems(page, lang))) {
    await locator.waitFor({ state: "visible", timeout: 3_000 });
    boxes.set(label, await boxOf(locator));
  }
  return boxes;
}

async function expectItemsInLeftColumn(page: Page, lang: Lang): Promise<void> {
  const column = await readLeftColumnBox(page);
  expect(column, `1280×800 ${lang}：左栏在`).not.toBeNull();
  if (column === null) throw new Error("unreachable");
  expect(column.top, `1280×800 ${lang}：左栏上面没有横跨主区的顶栏（左栏顶离页面顶不超过 24px）`).toBeLessThanOrEqual(24);
  for (const [label, box] of await itemBoxes(page, lang)) {
    expect(box.left, `1280×800 ${lang}：${label}在左栏里（左沿）`).toBeGreaterThanOrEqual(column.left - 0.5);
    expect(box.right, `1280×800 ${lang}：${label}在左栏里（右沿）`).toBeLessThanOrEqual(column.right + 0.5);
    expect(box.top, `1280×800 ${lang}：${label}在左栏里（上沿）`).toBeGreaterThanOrEqual(column.top - 0.5);
    expect(box.bottom, `1280×800 ${lang}：${label}在左栏里（下沿）`).toBeLessThanOrEqual(column.bottom + 0.5);
  }
}

async function expectItemsInOneTopRow(page: Page, lang: Lang): Promise<void> {
  const boxes = [...(await itemBoxes(page, lang)).entries()];
  const content = await boxOf(await firstInMainArea(page, page.getByTestId("project-list")));
  const sharedTop = Math.max(...boxes.map(([, b]) => b.top));
  const sharedBottom = Math.min(...boxes.map(([, b]) => b.bottom));
  expect(sharedTop, `390×844 ${lang}：四样在同一行（竖向有共同的一条线）`).toBeLessThan(sharedBottom);
  for (const [label, box] of boxes) {
    expect(box.bottom, `390×844 ${lang}：${label}在页面内容上方的顶栏里`).toBeLessThanOrEqual(content.top + 0.5);
    expect(box.left, `390×844 ${lang}：${label}不伸出窗口左边`).toBeGreaterThanOrEqual(-0.5);
    expect(box.right, `390×844 ${lang}：${label}不伸出窗口右边`).toBeLessThanOrEqual(390.5);
  }
}

async function readLocaleButtonAlpha(page: Page): Promise<number> {
  const color = z.string().parse(await page.evaluate(`(() => {
    const shown = [...document.querySelectorAll('[data-testid="locale-toggle"]')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    if (shown.length !== 1) throw new Error("expected exactly one visible locale button, found " + shown.length);
    return getComputedStyle(shown[0]).backgroundColor;
  })()`));
  const parts = (/^rgba?\(([^)]*)\)$/u.exec(color)?.[1] ?? "").split(/[\s,/]+/u).filter((p) => p.length > 0);
  return parts.length === 4 ? Number(parts[3]) : 1;
}

async function expectLocaleSwitchesToEnglish(page: Page, size: string): Promise<void> {
  await page.getByTestId("locale-toggle").filter({ visible: true }).click();
  await expect.poll(() => page.evaluate("document.documentElement.lang"), { message: `${size}：点中英文按钮后界面换成英文`, timeout: 3_000 }).toBe("en");
  await page.getByText(TITLE.en, { exact: true }).filter({ visible: true }).waitFor({ state: "visible", timeout: 3_000 });
  expect(await page.getByText(TITLE["zh-CN"], { exact: true }).filter({ visible: true }).count(), `${size}：中文标题已换掉`).toBe(0);
}

async function expectQuestionsOpen(page: Page, size: string): Promise<void> {
  await page.getByTestId("nav-questions-button").filter({ visible: true }).click();
  await expect.poll(() => page.getByTestId("question-inbox-view").isVisible(), { message: `${size}：点待回答入口打开问题集中答`, timeout: 3_000 }).toBe(true);
}

it("#398 验收 3 顶栏（宽屏）：1280×800 页面顶上没有横跨主区的顶栏，四样都在左栏里，中英文按钮平时透明，点待回答入口打开问题集中答，点中英文按钮换语言", async () => {
  await withShellBoard(TERMINALS, async ({ openBoard }) => {
    const page = await openBoard({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
    await expectItemsInLeftColumn(page, "zh-CN");
    expect(await readLocaleButtonAlpha(page), "1280×800：中英文按钮平时背景透明").toBe(0);
    await expectLocaleSwitchesToEnglish(page, "1280×800");
    await expectItemsInLeftColumn(page, "en");
    await expectQuestionsOpen(page, "1280×800");
  });
});

it("#398 验收 3 顶栏（窄屏）：390×844 四样都在一行顶栏里，中英文按钮平时透明，点待回答入口打开问题集中答，点中英文按钮换语言", async () => {
  await withShellBoard(TERMINALS, async ({ openBoard }) => {
    const page = await openBoard({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
    await expectItemsInOneTopRow(page, "zh-CN");
    expect(await readLocaleButtonAlpha(page), "390×844：中英文按钮平时背景透明").toBe(0);
    await expectLocaleSwitchesToEnglish(page, "390×844");
    await expectItemsInOneTopRow(page, "en");
    await expectQuestionsOpen(page, "390×844");
  });
});
