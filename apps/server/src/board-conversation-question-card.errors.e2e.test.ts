import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import { readTokenColor } from "./board-shell-test-fixture.ts";
import { listErrorNotice, measureNotice, reloadWithQuestionList } from "./board-conversation-question-card-test-fixture.ts";
import {
  ALPHA,
  MANUAL,
  issueHookToken,
  openConversation,
  withQuestionsBoard,
} from "./board-conversation-questions-test-fixture.ts";
import { registerSeg5Question } from "./board-seg5-test-fixture.ts";

// #432 验收标准 4（出错提示）：原来在集中答页上测的报错样子（#402 验收标准 4），搬到对话页上测，断言照原来的：
// 报错是行内「▲ + 危险色文字」，不铺底色。两种出错都查：
// - 题目列表拉不下来（网断）：打开等你的 AI（agy-manual，在等批准）的对话，问题区的列表出错提示（questions-error-banner）；
// - 提交答案失败（网断）：在甲的对话里点「允许这一次」，对话里的答失败提示（questions-feedback-banner）。
// 「文字」= 提示里按钮以外、除 ▲ 外的每段看得到的字；「背景透明」= 提示本身及其中按钮以外的每个框都不画背景。
interface FailureCase {
  readonly label: string;
  readonly noticeTestId: string;
  readonly fail: (page: Page, approvalId: string) => Promise<void>;
}

const FAILURES: readonly FailureCase[] = [
  {
    label: "题目列表拉不下来",
    noticeTestId: "questions-error-banner",
    fail: async (page) => {
      await reloadWithQuestionList(page, "network_down");
      await openConversation(page, MANUAL);
      await listErrorNotice(page).waitFor({ state: "visible" });
    },
  },
  {
    label: "提交答案失败",
    noticeTestId: "questions-feedback-banner",
    fail: async (page, approvalId) => {
      const view = await openConversation(page, ALPHA);
      const card = view.getByTestId(`question-card-${approvalId}`);
      await card.waitFor({ state: "visible" });
      const answerPath = `/api/questions/${approvalId}/answer`;
      await page.route((url) => decodeURIComponent(url.pathname) === answerPath, (route) => route.abort("failed"));
      await card.getByTestId(`question-allow-once-${approvalId}`).click();
      await view.getByTestId("questions-feedback-banner").waitFor({ state: "visible" });
    },
  },
];

it.each(FAILURES)("#432 验收标准 4（出错提示，原在集中答页上测）：$label 时，对话页里的提示前面有 ▲、文字为 --color-danger-fg、背景透明", async (failure) => {
  let approvalId = "";
  await withQuestionsBoard("zh-CN", async (server) => {
    approvalId = await registerSeg5Question(server, issueHookToken(server, ALPHA), {
      source: "hook", kind: "approval",
      approval: { toolName: "Bash", summary: "Rotate the build cache", command: "pnpm run cache:rotate", inputPreview: null, suggestions: [] },
    });
  }, async ({ page }) => {
    await failure.fail(page, approvalId);
    await page.mouse.move(1279, 799);
    const dangerFg = await readTokenColor(page, "--color-danger-fg");
    const notice = await measureNotice(page, failure.noticeTestId);
    const ownText = notice.pieces.filter((piece) => !piece.inButton);
    const message = ownText.filter((piece) => piece.text.replaceAll("▲", "").trim() !== "");

    expect(message.length, "提示有文字").toBeGreaterThan(0);
    expect(ownText.map((piece) => piece.text).join("").trim(), "提示前面有 ▲").toMatch(/^▲/u);
    expect(message.map((piece) => piece.color), "提示文字颜色等于 --color-danger-fg").toEqual(message.map(() => dangerFg));
    expect(notice.painted, "提示背景透明（不画底色的框）").toEqual([]);
  });
});
