import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import { z } from "zod";
import { COMPOSER_BROWSER_HELPERS, settleFrames, withComposerBoard } from "./board-composer-test-fixture.ts";

// #401 验收标准第 5 条（1440×900）：叫停确认原位替换。从外面认：
// - 详情页头 = 同时装着对话页二级标题（AI 名字）和叫停按钮的最小那层；点叫停前记下它，点后量同一个元素；
// - 确认条 = 确认键往外第一个带 dialog/alertdialog 角色或原 `stop-confirm-dialog` 的那层；没有就取装着确认、取消两键
//   往外第一个画了框（底色、边框或阴影）的那层（不出页头）；再没有就取装着这两个键的最小那层。
const WIDE = { width: 1440, height: 900 } as const;
const HEADER_MARK = "__orcaBoard401Header";

const BoxSchema = z.object({ left: z.number(), top: z.number(), right: z.number(), bottom: z.number(), width: z.number(), height: z.number() });
type Box = z.infer<typeof BoxSchema>;

async function markHeaderAndReadStop(page: Page): Promise<{ readonly header: Box; readonly stop: Box }> {
  await settleFrames(page);
  const raw: unknown = await page.evaluate(`(() => {${COMPOSER_BROWSER_HELPERS}
    const view = byTestId("conversation-view");
    const heading = view === null ? null : view.querySelector('h2, [role="heading"][aria-level="2"]');
    const stop = byTestId("stop-agent-button");
    if (heading === null || stop === null) throw new Error("detail heading or stop button missing");
    const header = commonAncestor([heading, stop]);
    window.${HEADER_MARK} = header;
    return { header: box(header), stop: box(stop) };
  })()`);
  return z.object({ header: BoxSchema, stop: BoxSchema }).parse(raw);
}

const ConfirmingSchema = z.object({ headerConnected: z.boolean(), header: BoxSchema, bar: BoxSchema });

async function readConfirming(page: Page): Promise<z.infer<typeof ConfirmingSchema>> {
  await settleFrames(page);
  const raw: unknown = await page.evaluate(`(() => {${COMPOSER_BROWSER_HELPERS}
    const header = window.${HEADER_MARK};
    const confirm = byTestId("stop-confirm-button");
    const cancel = byTestId("stop-cancel-button");
    if (confirm === null || cancel === null) throw new Error("confirm or cancel button missing");
    const pair = commonAncestor([confirm, cancel]);
    let drawn = null;
    for (let el = pair; el !== null && el !== header && drawn === null; el = el.parentElement) if (isDrawn(el)) drawn = el;
    const bar = confirm.closest('[role="alertdialog"], [role="dialog"], [data-testid="stop-confirm-dialog"]') ?? drawn ?? pair;
    return { headerConnected: header.isConnected, header: box(header), bar: box(bar) };
  })()`);
  return ConfirmingSchema.parse(raw);
}

async function focusedTestId(page: Page): Promise<string | null> {
  return z.string().nullable().parse(await page.evaluate("document.activeElement?.getAttribute('data-testid') ?? null"));
}

it("验收 5 叫停确认：确认条原位替换叫停按钮（左沿差不超过 2px 或在原位置区域内）、详情页头高度不变，Esc 取消后确认条消失、叫停按钮回来且有焦点", async () => {
  await withComposerBoard({ viewport: WIDE, locales: ["zh-CN"] }, async ({ page }) => {
    const stopButton = page.getByTestId("stop-agent-button");
    const confirmButton = page.getByTestId("stop-confirm-button");
    const before = await markHeaderAndReadStop(page);

    await stopButton.click();
    await confirmButton.waitFor({ state: "visible" });
    const confirming = await readConfirming(page);
    expect.soft(await stopButton.isVisible(), "点叫停后叫停按钮不在了").toBe(false);
    const leftDiff = Math.abs(confirming.bar.left - before.stop.left);
    const stopCenter = { x: before.stop.left + before.stop.width / 2, y: before.stop.top + before.stop.height / 2 };
    const coversOldSpot = stopCenter.x >= confirming.bar.left && stopCenter.x <= confirming.bar.right
      && stopCenter.y >= confirming.bar.top && stopCenter.y <= confirming.bar.bottom;
    expect.soft(leftDiff <= 2 || coversOldSpot,
      `确认条在叫停按钮原位（左沿差 ${leftDiff.toFixed(1)}px；原按钮中心${coversOldSpot ? "在" : "不在"}确认条里）`).toBe(true);
    expect.soft(confirming.headerConnected, "详情页头还是原来那个").toBe(true);
    expect.soft(Math.abs(confirming.header.height - before.header.height),
      `详情页头高度跟点之前一样（前 ${before.header.height.toFixed(1)}px，后 ${confirming.header.height.toFixed(1)}px）`).toBeLessThanOrEqual(1);

    await page.keyboard.press("Escape");
    await expect.poll(() => confirmButton.isVisible(), { message: "按 Esc 后确认条消失", timeout: 2_000 }).toBe(false);
    await expect.poll(() => stopButton.isVisible(), { message: "按 Esc 后叫停按钮回来", timeout: 2_000 }).toBe(true);
    await expect.poll(() => focusedTestId(page), { message: "按 Esc 后焦点在叫停按钮上", timeout: 2_000 }).toBe("stop-agent-button");
  });
});

it("验收 5 叫停确认：点确认照旧叫停，终端收到叫停（防改坏）", async () => {
  await withComposerBoard({ viewport: WIDE, locales: ["zh-CN"] }, async (board) => {
    await board.page.getByTestId("stop-agent-button").click();
    await board.page.getByTestId("stop-confirm-button").click();
    await expect.poll(() => board.interruptsReceived(), { message: "点确认后终端收到一次叫停", timeout: 3_000 }).toBe(1);
  });
});
