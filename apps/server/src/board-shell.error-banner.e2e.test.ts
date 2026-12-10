import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import { z } from "zod";
import { boxOf, firstInMainArea, withShellBoard, type ShellTerminal } from "./board-shell-test-fixture.ts";

// #398 验收第 6 条：全局报错（data-testid="error-banner"）吸顶、文字前有 ▲。
// 造一个全局报错：拦下「标看过」请求让它失败（打开一个有新回复的 AI 时板子会发这个请求），再回到总览；
// 总览放 30 多个 AI，页面比窗口高，然后把能滚的都滚到底。
const MANY_IDLE: readonly ShellTerminal[] = [...Array(32).keys()].map((i) => ({
  address: `t${String(i + 10)}`, name: `gamma-idle-${String(i).padStart(2, "0")}`, project: "gamma-repo", status: "idle" as const,
}));
const TERMINALS: readonly ShellTerminal[] = [
  { address: "t1", name: "alpha-replied", project: "alpha-repo", status: "done" },
  { address: "t2", name: "alpha-working", project: "alpha-repo", status: "working" },
  ...MANY_IDLE,
];
const VIEWPORT = { width: 1280, height: 800 } as const;
const MARK_READ = /\/agents\/[^/]+\/read$/u;

async function raiseGlobalErrorOnOverview(page: Page): Promise<void> {
  await page.route(MARK_READ, (route) => route.abort());
  await (await firstInMainArea(page, page.getByText("alpha-replied", { exact: true }))).click();
  await page.getByTestId("error-banner").waitFor({ state: "visible", timeout: 5_000 });
  await page.getByTestId("detail-back-button").click();
  await page.getByTestId("conversation-view").waitFor({ state: "detached", timeout: 5_000 });
}

// 把窗口和页面里每个能竖着滚的区域都滚到底，返回一共滚了多少像素。
async function scrollEverythingToBottom(page: Page): Promise<number> {
  return z.number().parse(await page.evaluate(`(() => {
    const scrollers = [...document.querySelectorAll("*")].filter((el) => /(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1);
    for (const el of scrollers) el.scrollTop = el.scrollHeight;
    window.scrollTo(0, document.scrollingElement.scrollHeight);
    return window.scrollY + scrollers.reduce((sum, el) => sum + el.scrollTop, 0);
  })()`));
}

// ▲ 可以是文字本身的第一个字，也可以是报错条或它里面第一个带字元素的 ::before。
async function readMarkBeforeText(page: Page): Promise<{ readonly text: string; readonly marked: boolean }> {
  return z.object({ text: z.string(), marked: z.boolean() }).parse(await page.evaluate(`(() => {
    const banner = document.querySelector('[data-testid="error-banner"]');
    const text = banner.innerText.trim();
    const firstWithText = [...banner.querySelectorAll("*")].find((el) => el.childElementCount === 0 && el.textContent.trim() !== "");
    const before = [banner, firstWithText].filter((el) => el !== undefined).map((el) => getComputedStyle(el, "::before").content);
    return { text, marked: text.startsWith("▲") || before.some((content) => /^"\\s*▲/.test(content)) };
  })()`));
}

it("#398 验收 6 全局报错：出全局报错时把页面滚到底，报错条仍在视口里；文字前有 ▲", async () => {
  await withShellBoard(TERMINALS, async ({ openBoard }) => {
    const page = await openBoard({ viewport: VIEWPORT, locale: "zh-CN" });
    await raiseGlobalErrorOnOverview(page);
    const overview = await boxOf(await firstInMainArea(page, page.getByTestId("project-list")));
    expect(overview.bottom, "总览比窗口高，确实有地方可滚").toBeGreaterThan(VIEWPORT.height);

    const scrolled = await scrollEverythingToBottom(page);
    expect(scrolled, "页面确实往下滚了").toBeGreaterThan(0);
    const banner = await boxOf(page.getByTestId("error-banner"));
    expect(banner.top, "滚到底后报错条上沿仍在视口里").toBeGreaterThanOrEqual(-0.5);
    expect(banner.bottom, "滚到底后报错条下沿仍在视口里").toBeLessThanOrEqual(VIEWPORT.height + 0.5);

    const mark = await readMarkBeforeText(page);
    expect(mark.marked, `报错文字前有 ▲（现在是「${mark.text}」）`).toBe(true);
  });
});
