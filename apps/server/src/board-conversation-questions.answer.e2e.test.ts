import type { Locator, Page } from "playwright-core";
import { expect, it } from "vitest";
import {
  ALPHA,
  BETA,
  inboxWasEverShown,
  issueHookToken,
  openConversation,
  recordAnswerPosts,
  withQuestionsBoard,
  type FixtureAi,
} from "./board-conversation-questions-test-fixture.ts";
import { registerSeg5Question, waitSeg5QuestionOnce } from "./board-seg5-test-fixture.ts";
import type { RunningServer } from "./index.ts";

// #430 验收标准 1、2：在 AI 自己的对话页里就地答批准题、一次问 2 道的选择题。

const APPROVAL = {
  source: "hook",
  kind: "approval",
  approval: { toolName: "Bash", summary: "Run the alpha build", command: "pnpm run build:alpha", inputPreview: null, suggestions: [] },
} as const;

const BRANCH_ITEM = {
  question: "Which branch should the beta fix go to?", multiSelect: false, allowFreeText: false,
  options: [{ label: "main" }, { label: "release-2026-12" }],
};
const CHECKS_ITEM = {
  question: "Which checks should run before merging?", multiSelect: true, allowFreeText: false,
  options: [{ label: "lint" }, { label: "e2e" }],
};
const ASK_TWO = { source: "hook", kind: "ask_user", askUser: { items: [BRANCH_ITEM, CHECKS_ITEM] } } as const;

interface Box { readonly top: number; readonly bottom: number }

async function readBox(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("element has no box on screen");
  return { top: box.y, bottom: box.y + box.height };
}

async function expectStillOnConversation(page: Page, ai: FixtureAi): Promise<void> {
  const view = page.getByTestId("conversation-view");
  expect(await view.getByRole("heading", { name: ai.name, exact: true }).isVisible(), `还停在 ${ai.name} 的对话页`).toBe(true);
  expect(await page.getByTestId(`agent-row-${ai.agentId}`).getAttribute("aria-selected"), `左栏选中的还是 ${ai.name}`).toBe("true");
  expect(await page.getByTestId("question-inbox-view").count(), "集中答页现在不在屏上").toBe(0);
  expect(await inboxWasEverShown(page), "集中答页从打开看板起一次都没出现过").toBe(false);
}

async function answerApprovalInConversation(
  page: Page,
  server: RunningServer,
  questionId: string,
  click: (card: Locator) => Promise<void>,
): Promise<{ readonly status: string; readonly answer?: unknown }> {
  const card = page.getByTestId("conversation-view").getByTestId(`question-card-${questionId}`);
  await card.waitFor({ state: "visible" });
  const hookWait = waitSeg5QuestionOnce(server, issueHookToken(server, ALPHA), questionId);
  await click(card);
  const result = await hookWait;
  await card.waitFor({ state: "detached" });
  return result;
}

it("#430 验收标准 1（批准题就地答·允许）：题在消息列表之后、发话框之前；点允许后发出 {kind:approval,decision:allow}，题消失，全程停在这个对话页", async () => {
  let questionId = "";
  await withQuestionsBoard("zh-CN", async (server) => {
    questionId = await registerSeg5Question(server, issueHookToken(server, ALPHA), APPROVAL);
  }, async ({ page, server }) => {
    const posts = recordAnswerPosts(page);
    const view = await openConversation(page, ALPHA);
    const card = view.getByTestId(`question-card-${questionId}`);
    await card.waitFor({ state: "visible" });

    const lastReply = await readBox(view.getByText(ALPHA.lastReply ?? ""));
    const cardBox = await readBox(card);
    const composer = await readBox(page.getByTestId("message-composer"));
    expect(cardBox.top, "题的上沿不高于最后一条消息的下沿（在消息列表之后）").toBeGreaterThanOrEqual(lastReply.bottom - 1);
    expect(cardBox.bottom, "题的下沿不低于发话框的上沿（在发话框之前）").toBeLessThanOrEqual(composer.top + 1);

    const result = await answerApprovalInConversation(page, server, questionId, async (shown) => {
      await shown.getByTestId(`question-allow-once-${questionId}`).click();
    });
    expect(result.status, "后台收到了答案").toBe("answered");
    expect(posts, "发到后台的请求：一次，内容跟集中答页点「允许这一次」发的一样").toEqual([
      { questionId, body: { answer: { kind: "approval", decision: "allow" } } },
    ]);
    await expectStillOnConversation(page, ALPHA);
  });
});

it("#430 验收标准 1（批准题就地答·拒绝）：点拒绝后发出 {kind:approval,decision:deny}，题消失，全程停在这个对话页", async () => {
  let questionId = "";
  await withQuestionsBoard("zh-CN", async (server) => {
    questionId = await registerSeg5Question(server, issueHookToken(server, ALPHA), APPROVAL);
  }, async ({ page, server }) => {
    const posts = recordAnswerPosts(page);
    await openConversation(page, ALPHA);
    const result = await answerApprovalInConversation(page, server, questionId, async (shown) => {
      await shown.getByTestId(`question-deny-${questionId}`).click();
    });
    expect(result.status, "后台收到了答案").toBe("answered");
    expect(posts, "发到后台的请求：一次，内容跟集中答页点「拒绝」（不填理由）发的一样").toEqual([
      { questionId, body: { answer: { kind: "approval", decision: "deny" } } },
    ]);
    await expectStillOnConversation(page, ALPHA);
  });
});

it("#430 验收标准 2（一次问 2 道）：两道的选项都显示；只答 1 道发不出去；两道都选了点一次就发出，两道的选择都在；发完题消失", async () => {
  let questionId = "";
  await withQuestionsBoard("zh-CN", async (server) => {
    questionId = await registerSeg5Question(server, issueHookToken(server, BETA), ASK_TWO);
  }, async ({ page, server }) => {
    const posts = recordAnswerPosts(page);
    const view = await openConversation(page, BETA);
    const card = view.getByTestId(`question-card-${questionId}`);
    await card.waitFor({ state: "visible" });
    for (const [itemIndex, item] of [BRANCH_ITEM, CHECKS_ITEM].entries()) {
      expect(await card.getByText(item.question).isVisible(), `第 ${String(itemIndex + 1)} 道的题目显示`).toBe(true);
      for (const optIndex of item.options.keys()) {
        const option = card.getByTestId(`ask-option-${questionId}-${String(itemIndex)}-${String(optIndex)}`);
        expect(await option.isVisible(), `第 ${String(itemIndex + 1)} 道的第 ${String(optIndex + 1)} 个选项显示`).toBe(true);
      }
    }

    const submit = card.getByTestId(`question-submit-ask-${questionId}`);
    await card.getByTestId(`ask-option-${questionId}-0-1`).click();
    expect(await submit.isDisabled(), "只答第 1 道时提交按钮按不下").toBe(true);
    await submit.click({ force: true });

    await card.getByTestId(`ask-option-${questionId}-1-0`).click();
    await card.getByTestId(`ask-option-${questionId}-1-1`).click();
    expect(await submit.isDisabled(), "两道都选了以后提交按钮能按").toBe(false);
    const hookWait = waitSeg5QuestionOnce(server, issueHookToken(server, BETA), questionId);
    await submit.click();
    const result = await hookWait;
    await card.waitFor({ state: "detached" });

    const expectedAnswer = {
      kind: "ask_user",
      answers: [
        { question: BRANCH_ITEM.question, selectedLabels: ["release-2026-12"] },
        { question: CHECKS_ITEM.question, selectedLabels: ["lint", "e2e"] },
      ],
    };
    expect(result, "后台收到的答案里两道的选择都在").toMatchObject({ status: "answered", answer: expectedAnswer });
    expect(posts, "只答 1 道时没发出任何请求；两道都选了点一次只发出一次，两道的选择都在").toEqual([
      { questionId, body: { answer: expectedAnswer } },
    ]);
    await expectStillOnConversation(page, BETA);
  });
});
