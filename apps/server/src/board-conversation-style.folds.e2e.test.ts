import { expect, it } from "vitest";
import { readExpanded, readFolded, readTokens, readUnreadable } from "./board-conversation-style-measure-test-fixture.ts";
import { SCREEN_TEXT, WIDE, withConversationBoard } from "./board-conversation-style-test-fixture.ts";

// #400 验收标准第 6、7 条：看不懂的段落收轻；思考和工具调用收起时是一行折叠条，展开后左缩进加 1px 竖线。
const FOLDS = [
  { what: "思考", block: "block-thinking-", toggle: "thinking-toggle-", body: "thinking-body-" },
  { what: "工具调用", block: "block-tool-", toggle: "tool-toggle-", body: "tool-call-body-" },
] as const;

it("#400 第 6 条 看不懂的段落：背景不是黄色（≠ --color-status-waiting-bg）、没有边框", async () => {
  await withConversationBoard({ size: WIDE }, async ({ page }) => {
    const tokens = await readTokens(page, ["--color-status-waiting-bg"], []);
    const unreadable = await readUnreadable(page);
    expect(unreadable.backgrounds, "看不懂的段落里各处的底色").not.toContain(tokens["--color-status-waiting-bg"]);
    expect(unreadable.bordered, "看不懂的段落里带边框的元素").toEqual([]);
  });
});

it("#400 第 6 条 看不懂的段落：「查看终端画面」照旧能打开终端画面（防改坏）", async () => {
  await withConversationBoard({ size: WIDE }, async ({ page }) => {
    const unreadable = page.getByTestId("conversation-view").locator('[data-testid^="block-unreadable-"]');
    await unreadable.getByRole("button").click();
    await page.getByTestId("terminal-live-screen").filter({ hasText: SCREEN_TEXT }).waitFor({ state: "visible", timeout: 5_000 });
    expect(await page.getByTestId("terminal-live-screen").innerText(), "打开的终端画面").toContain(SCREEN_TEXT);
  });
});

it("#400 第 7 条 思考和工具调用：收起时只占一行、没有四边框", async () => {
  await withConversationBoard({ size: WIDE }, async ({ page }) => {
    const looks = [];
    for (const fold of FOLDS) {
      const id = await page.getByTestId("conversation-view").locator(`[data-testid^="${fold.block}"]`).first().getAttribute("data-testid");
      looks.push({ what: fold.what, ...(await readFolded(page, id ?? `${fold.block}(missing)`)) });
    }
    expect(looks, "收起时：行数 1、四边都有边框的元素没有").toMatchObject(FOLDS.map((f) => ({ what: f.what, lines: 1, fourSided: [] })));
  });
});

it("#400 第 7 条 思考和工具调用：展开后内容区左边框 1px、有左缩进", async () => {
  await withConversationBoard({ size: WIDE }, async ({ page }) => {
    const looks = [];
    for (const fold of FOLDS) {
      const block = page.getByTestId("conversation-view").locator(`[data-testid^="${fold.block}"]`).first();
      const id = (await block.getAttribute("data-testid")) ?? `${fold.block}(missing)`;
      await block.locator(`[data-testid^="${fold.toggle}"]`).click();
      await block.locator(`[data-testid^="${fold.body}"]`).waitFor({ state: "visible", timeout: 3_000 });
      const expanded = await readExpanded(page, id, { toggle: fold.toggle, body: fold.body });
      const thinLeftLine = expanded.lines.some((l) => l.width === 1 && l.visible && l.style !== "none" && l.style !== "hidden" && l.left < expanded.contentStart);
      looks.push({ what: fold.what, thinLeftLine, indentPx: expanded.contentStart - expanded.barStart, leftBorders: expanded.lines });
    }
    expect(looks, "展开后：内容区左边有 1px 竖线").toMatchObject(FOLDS.map((f) => ({ what: f.what, thinLeftLine: true })));
    for (const look of looks) expect(look.indentPx, `${look.what}展开后内容比折叠条起点往右缩进的距离`).toBeGreaterThanOrEqual(4);
  });
});
