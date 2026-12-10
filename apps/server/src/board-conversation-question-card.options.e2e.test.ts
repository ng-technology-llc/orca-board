import { expect, it } from "vitest";
import { readTokenColor } from "./board-shell-test-fixture.ts";
import { measureOption } from "./board-conversation-question-card-test-fixture.ts";
import { BETA, issueHookToken, openConversation, withQuestionsBoard, type BoardLocale } from "./board-conversation-questions-test-fixture.ts";
import { registerSeg5Question } from "./board-seg5-test-fixture.ts";

// #432 验收标准 4（选项）：原来在集中答页上测的选项样子（#402 验收标准 3），搬到提问的 AI（乙）的对话页上测，断言照原来的：
// 选项是无边框、底色 --color-bg-raised、与选项区同宽的整行按钮；推荐项 --color-accent-bg 底、--color-accent-border 边，
// 同一行写「推荐」（英文照词典）。第 0 项是推荐项，第 1、2 项是普通选项；选项区 = 装下这一题全部选项的最小的框。
// 原测试里「点选项再提交照旧能答」那条，#430 验收测试（board-conversation-questions.answer）已在对话页上覆盖，不重复。
const WIDTH_TOLERANCE_PX = 0.5;
const ASK_OPTIONS = [
  { label: "Ship behind a flag", recommended: true, description: "Turn it on for one project first" },
  { label: "Ship to everyone" },
  { label: "Wait a week" },
] as const;
/** Dictionary `questions.ask_recommended_badge`. */
const RECOMMENDED_WORD: Readonly<Record<BoardLocale, string>> = { "zh-CN": "推荐", en: "Recommended" };

it.each(["zh-CN", "en"] as const)(
  "#432 验收标准 4（选项，原在集中答页上测）：对话页里普通选项边框宽 0、底色 --color-bg-raised、与选项区同宽；推荐项 --color-accent-bg 底、--color-accent-border 边、同一行有「推荐」（%s）",
  async (locale) => {
    let askId = "";
    await withQuestionsBoard(locale, async (server) => {
      askId = await registerSeg5Question(server, issueHookToken(server, BETA), {
        source: "hook", kind: "ask_user",
        askUser: { items: [{ question: "Which rollout plan should we take?", multiSelect: false, allowFreeText: false, options: ASK_OPTIONS }] },
      });
    }, async ({ page }) => {
      const view = await openConversation(page, BETA);
      await view.getByTestId(`question-card-${askId}`).waitFor({ state: "visible" });
      await page.mouse.move(1279, 799);
      const optionIds = [...ASK_OPTIONS.keys()].map((index) => `ask-option-${askId}-0-${String(index)}`);
      const raised = await readTokenColor(page, "--color-bg-raised");
      const accentBg = await readTokenColor(page, "--color-accent-bg");
      const accentBorder = await readTokenColor(page, "--color-accent-border");

      for (const optionId of optionIds.slice(1)) {
        const option = await measureOption(page, optionId, optionIds);
        expect(option.borderWidths, `${locale} 普通选项 ${optionId} 四边边框宽 0`).toEqual([0, 0, 0, 0]);
        expect(option.background, `${locale} 普通选项 ${optionId} 背景等于 --color-bg-raised`).toBe(raised);
        expect(
          Math.abs(option.width - option.areaContentWidth),
          `${locale} 普通选项 ${optionId} 宽 ${String(option.width)}px 等于选项区宽 ${String(option.areaContentWidth)}px`,
        ).toBeLessThanOrEqual(WIDTH_TOLERANCE_PX);
      }

      const recommended = await measureOption(page, optionIds[0] ?? "", optionIds);
      expect(recommended.background, `${locale} 推荐项背景等于 --color-accent-bg`).toBe(accentBg);
      expect(recommended.borderColors, `${locale} 推荐项四边边框颜色等于 --color-accent-border`)
        .toEqual([accentBorder, accentBorder, accentBorder, accentBorder]);
      expect(recommended.borderWidths.every((width) => width > 0), `${locale} 推荐项四边都画了边框（${recommended.borderWidths.join("/")}）`).toBe(true);
      expect(recommended.shownText, `${locale} 推荐项同一行里看得到「${RECOMMENDED_WORD[locale]}」`).toContain(RECOMMENDED_WORD[locale]);
    });
  },
);
