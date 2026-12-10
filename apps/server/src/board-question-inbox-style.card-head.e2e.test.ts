import { expect, it } from "vitest";
import { readCardHead, type CardHead } from "./board-question-inbox-style-measure-test-fixture.ts";
import { withQuestionInbox, type InboxLocale } from "./board-question-inbox-style-test-fixture.ts";

// #402 验收标准 2：每张问题卡的卡头并成一行，等待时长靠右。
// 卡头 = 卡里装着等待时长、又不含卡身（按钮、命令、终端画面、登录提示）的最大那个框。
// 「上沿对齐（同一行）」按「卡头里每样东西都落在同一条横带上」判：最低的上沿仍高于最高的下沿，
// 也就是没有任何一样被挤到第二行（原来两行堆叠时，第二行的上沿低于第一行的下沿）。
const EDGE_TOLERANCE_PX = 0.5;
/** Every waiting time the board prints (dictionary `board.duration_*`). */
const WAITING_TIME: Readonly<Record<InboxLocale, RegExp>> = {
  "zh-CN": /不到 1 分钟|\d+ 天(?: \d+ 小时)?|\d+ 小时(?: \d+ 分钟)?|\d+ 分钟/u,
  en: /< 1m|\d+d(?: \d+h)?|\d+h(?: \d+m)?|\d+m\b/u,
};

function describeItems(head: CardHead): string {
  return head.items.map((item) => `${item.what}@${item.top.toFixed(1)}–${item.bottom.toFixed(1)}`).join("，");
}

it("#402 验收标准 2（卡头）：每张问题卡卡头里的元素上沿对齐在同一行，等待时长右沿到卡头右沿不超过卡头内边距（中英文）", async () => {
  await withQuestionInbox(["zh-CN", "en"], async ({ page, cards }, locale) => {
    expect(cards.length, "四张卡（批准、提问、回终端答、去登录）都在").toBe(4);
    for (const card of cards) {
      const head = await readCardHead(page, card, WAITING_TIME[locale]);
      const where = `${locale} 卡 ${card.id}`;
      expect(head.text, `${where}：卡头里有 AI 名`).toContain(card.agentName);
      expect(head.text, `${where}：卡头里有机器`).toContain(card.machine);

      const lowestTop = Math.max(...head.items.map((item) => item.top));
      const highestBottom = Math.min(...head.items.map((item) => item.bottom));
      expect(lowestTop, `${where}：卡头里的元素在同一行（${describeItems(head)}）`).toBeLessThan(highestBottom);

      const gap = head.headRight - head.headBorderRight - head.waitingTimeRight;
      expect(gap, `${where}：等待时长没有伸出卡头`).toBeGreaterThanOrEqual(-EDGE_TOLERANCE_PX);
      expect(
        gap,
        `${where}：等待时长右沿到卡头右沿 ${gap.toFixed(1)}px，不超过卡头右内边距 ${String(head.headPaddingRight)}px`,
      ).toBeLessThanOrEqual(head.headPaddingRight + EDGE_TOLERANCE_PX);
    }
  });
});
