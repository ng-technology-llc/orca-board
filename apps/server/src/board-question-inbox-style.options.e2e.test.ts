import { expect, it } from "vitest";
import { readOption, readTokenColor } from "./board-question-inbox-style-measure-test-fixture.ts";
import { ASK_OPTIONS, withQuestionInbox, type InboxLocale } from "./board-question-inbox-style-test-fixture.ts";
import { waitSeg5QuestionOnce } from "./board-seg5-test-fixture.ts";

// #402 验收标准 3：选项是无边框、底色 --color-bg-raised 的整行按钮；推荐项 --color-accent-bg 底、
// --color-accent-border 边，同一行写「推荐」（英文照词典）；点选项照旧能答。
// 第 0 项「Ship behind a flag」是推荐项，第 1、2 项是普通选项；选项区 = 装下这一题全部选项的最小的框。
const WIDTH_TOLERANCE_PX = 0.5;
/** Dictionary `questions.ask_recommended_badge`. */
const RECOMMENDED_WORD: Readonly<Record<InboxLocale, string>> = { "zh-CN": "推荐", en: "Recommended" };

it("#402 验收标准 3（选项）：普通选项边框宽 0、底色 --color-bg-raised、与选项区同宽；推荐项 --color-accent-bg 底、--color-accent-border 边、同一行有「推荐」（中英文）", async () => {
  await withQuestionInbox(["zh-CN", "en"], async ({ page, seeded }, locale) => {
    const optionIds = [...ASK_OPTIONS.keys()].map((index) => `ask-option-${seeded.askId}-0-${String(index)}`);
    const raised = await readTokenColor(page, "--color-bg-raised");
    const accentBg = await readTokenColor(page, "--color-accent-bg");
    const accentBorder = await readTokenColor(page, "--color-accent-border");

    for (const optionId of optionIds.slice(1)) {
      const option = await readOption(page, optionId, optionIds);
      expect(option.borderWidths, `${locale} 普通选项 ${optionId} 四边边框宽 0`).toEqual([0, 0, 0, 0]);
      expect(option.background, `${locale} 普通选项 ${optionId} 背景等于 --color-bg-raised`).toBe(raised);
      expect(
        Math.abs(option.width - option.areaContentWidth),
        `${locale} 普通选项 ${optionId} 宽 ${String(option.width)}px 等于选项区宽 ${String(option.areaContentWidth)}px`,
      ).toBeLessThanOrEqual(WIDTH_TOLERANCE_PX);
    }

    const recommended = await readOption(page, optionIds[0] ?? "", optionIds);
    expect(recommended.background, `${locale} 推荐项背景等于 --color-accent-bg`).toBe(accentBg);
    expect(recommended.borderColors, `${locale} 推荐项四边边框颜色等于 --color-accent-border`).toEqual([accentBorder, accentBorder, accentBorder, accentBorder]);
    expect(recommended.borderWidths.every((width) => width > 0), `${locale} 推荐项四边都画了边框（${recommended.borderWidths.join("/")}）`).toBe(true);
    expect(recommended.shownText, `${locale} 推荐项同一行里看得到「${RECOMMENDED_WORD[locale]}」`).toContain(RECOMMENDED_WORD[locale]);
  });
});

it("#402 验收标准 3（选项）：点选项再提交照旧能答，提问的 AI 收到所点的那一项", async () => {
  await withQuestionInbox(["zh-CN"], async ({ page, server, hookToken, seeded }) => {
    const picked = ASK_OPTIONS[1].label;
    const answered = waitSeg5QuestionOnce(server, hookToken, seeded.askId);
    await page.getByTestId(`ask-option-${seeded.askId}-0-1`).click();
    await page.getByTestId(`question-submit-ask-${seeded.askId}`).click();

    const result = await answered;
    expect(result.status, "问题已答").toBe("answered");
    expect(JSON.stringify(result.answer), "AI 收到的回答是所点的选项").toContain(picked);
    await page.getByTestId(`question-card-${seeded.askId}`).waitFor({ state: "detached" });
  });
});
