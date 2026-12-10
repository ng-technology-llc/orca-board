import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import { z } from "zod";
import { colorDistance, decodePng, type Rgb } from "./board-live-terminal-pixels-test-fixture.ts";
import { EdgesSchema, inPage, readTokens } from "./board-conversation-style-measure-test-fixture.ts";
import { LONG_REPLY_MARK, WIDE, aiReplyRecord, withConversationBoard } from "./board-conversation-style-test-fixture.ts";

// #400 验收标准第 8 条：滚离顶部后顶边渐隐；往上翻、来了新消息时「有新消息」提示居中、不用满底强调色。
// 渐隐看截图：把一条长回复整块涂成品红、滚到顶边下面，顶边一段应从面板底色渐变到品红（不管渐隐怎么画出来）。
const MAGENTA: Rgb = [255, 0, 255];
const OVERLAP_PX = 100;
const STRIP_PX = 96;

/** Paints the AI reply containing `mark` magenta and scrolls its top `OVERLAP_PX` above the scroll area's top edge. */
async function scrollPaintedReplyUnderTopEdge(page: Page, mark: string): Promise<void> {
  await inPage(page, `
    const block = blocksOf("assistant").find((b) => b.textContent.includes(${JSON.stringify(mark)}));
    if (block === undefined) throw new Error("no reply containing ${mark}");
    for (const el of subtree(block)) for (const p of ["background-color", "color", "border-color"]) el.style.setProperty(p, "rgb(255, 0, 255)", "important");
    if (boxOf(block).height < ${String(OVERLAP_PX + STRIP_PX + 20)}) throw new Error("the painted reply is too short to cover the top edge");
    const scroll = scrollAreaOf(block);
    const scrolled = new Promise((resolve) => scroll.addEventListener("scroll", resolve, { once: true }));
    scroll.scrollTop += boxOf(block).top - clientBox(scroll).top + ${String(OVERLAP_PX)};
    await scrolled;
    return null;
  `, z.null());
}

/** The top rows of the scroll area at its horizontal middle (share of the way from panel color to magenta), and the panel color. */
async function readTopEdge(page: Page): Promise<{ readonly panel: Rgb; readonly shares: readonly number[] }> {
  const area = await inPage(page, "return clientBox(scrollAreaOf(allBlocks()[0]));", EdgesSchema);
  const top = Math.ceil(area.top);
  const strip = decodePng(await page.screenshot({ clip: { x: Math.round((area.left + area.right) / 2), y: top, width: 1, height: STRIP_PX }, animations: "disabled" }));
  const gutter = decodePng(await page.screenshot({ clip: { x: Math.ceil(area.left) + 2, y: top + 200, width: 1, height: 1 }, animations: "disabled" }));
  const panel = gutter.pixel(0, 0);
  const total = colorDistance(panel, MAGENTA);
  const shares = [...Array(STRIP_PX).keys()].map((y) => Math.round((colorDistance(strip.pixel(0, y), panel) / total) * 100) / 100);
  return { panel, shares };
}

it("#400 第 8 条 滚动：滚离顶部后，顶边出现一段从面板底色到透明的渐隐", async () => {
  await withConversationBoard({ size: WIDE }, async ({ page }) => {
    await scrollPaintedReplyUnderTopEdge(page, LONG_REPLY_MARK);
    const look = async (): Promise<Record<string, unknown>> => {
      const { panel, shares } = await readTopEdge(page);
      return {
        topEdgeIsPanel: (shares[0] ?? 1) <= 0.2,
        belowFadeIsContent: (shares[STRIP_PX - 1] ?? 0) >= 0.8,
        gradualRows: shares.filter((s) => s > 0.2 && s < 0.8).length >= 3,
        panel, shares: shares.join(" "),
      };
    };
    await expect.poll(look, {
      message: "顶边第一行是面板底色、渐隐以下是内容本色、中间至少 3 行是两者之间的过渡（shares：0 = 面板底色，1 = 内容）",
      timeout: 3_000,
    }).toMatchObject({ topEdgeIsPanel: true, belowFadeIsContent: true, gradualRows: true });
  });
});

it("#400 第 8 条 滚动：往上翻、来了新消息时，「有新消息」提示水平居中（左右差 ≤2px）、背景不是 --color-accent", async () => {
  await withConversationBoard({ size: WIDE }, async ({ page, appendRecord }) => {
    await inPage(page, `
      const scroll = scrollAreaOf(allBlocks()[0]);
      if (scroll.scrollTop === 0) throw new Error("the conversation did not open at its bottom");
      const scrolled = new Promise((resolve) => scroll.addEventListener("scroll", resolve, { once: true }));
      scroll.scrollTop = 0;
      await scrolled;
      return null;
    `, z.null());
    appendRecord(aiReplyRecord("NEW_ARRIVAL_400 one more reply arrived while scrolled up."));
    await page.getByTestId("jump-latest-button").waitFor({ state: "visible", timeout: 5_000 });
    const tokens = await readTokens(page, ["--color-accent"], []);
    const pill = await inPage(page, `
      const pill = document.querySelector('[data-testid="jump-latest-button"]');
      if (pill === null) throw new Error("no new-messages prompt");
      return { box: boxOf(pill), backgrounds: subtree(pill).map((el) => getComputedStyle(el).backgroundColor), area: clientBox(scrollAreaOf(allBlocks()[0])) };
    `, z.object({ box: EdgesSchema, backgrounds: z.array(z.string()), area: EdgesSchema }));
    const leftGap = pill.box.left - pill.area.left;
    const rightGap = pill.area.right - pill.box.right;
    expect(Math.abs(leftGap - rightGap), `「有新消息」左边距滚动区 ${String(leftGap)}px、右边 ${String(rightGap)}px`).toBeLessThanOrEqual(2);
    expect(pill.backgrounds, "「有新消息」提示里各处的背景").not.toContain(tokens["--color-accent"]);
  });
});
