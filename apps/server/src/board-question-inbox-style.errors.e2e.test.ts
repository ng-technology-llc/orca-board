import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import { readNotice, readTokenColor } from "./board-question-inbox-style-measure-test-fixture.ts";
import { withQuestionInbox, type SeededQuestions } from "./board-question-inbox-style-test-fixture.ts";

// #402 验收标准 4：问题页的报错是行内「▲ + 危险色文字」，不铺底色。两种出错都查。
// 「文字」= 报错里按钮以外、除 ▲ 外的每段看得到的字；「背景透明」= 报错本身及其中按钮以外的每个框都不画背景。
interface FailureCase {
  readonly label: string;
  readonly noticeTestId: string;
  readonly fail: (page: Page, seeded: SeededQuestions) => Promise<void>;
}

const FAILURES: readonly FailureCase[] = [
  {
    label: "刷新问题清单失败",
    noticeTestId: "questions-error-banner",
    fail: async (page) => {
      await page.route((url) => url.pathname === "/api/questions", (route) => route.abort("failed"));
      await page.getByTestId("questions-refresh-button").click();
    },
  },
  {
    label: "提交答案失败",
    noticeTestId: "questions-feedback-banner",
    fail: async (page, seeded) => {
      const answerPath = `/api/questions/${seeded.approvalId}/answer`;
      await page.route((url) => decodeURIComponent(url.pathname) === answerPath, (route) => route.abort("failed"));
      await page.getByTestId(`question-allow-once-${seeded.approvalId}`).click();
    },
  },
];

it.each(FAILURES)("#402 验收标准 4（报错）：$label 时，问题页报错前面有 ▲、文字为 --color-danger-fg、背景透明", async (failure) => {
  await withQuestionInbox(["zh-CN"], async ({ page, seeded }) => {
    await failure.fail(page, seeded);
    await page.getByTestId(failure.noticeTestId).waitFor({ state: "visible" });
    const dangerFg = await readTokenColor(page, "--color-danger-fg");
    const notice = await readNotice(page, failure.noticeTestId);
    const ownText = notice.pieces.filter((piece) => !piece.inButton);
    const message = ownText.filter((piece) => piece.text.replaceAll("▲", "").trim() !== "");

    expect(message.length, "报错有文字").toBeGreaterThan(0);
    expect(ownText.map((piece) => piece.text).join("").trim(), "报错前面有 ▲").toMatch(/^▲/u);
    expect(message.map((piece) => piece.color), "报错文字颜色等于 --color-danger-fg").toEqual(message.map(() => dangerFg));
    expect(notice.painted, "报错背景透明（不画底色的框）").toEqual([]);
  });
});
