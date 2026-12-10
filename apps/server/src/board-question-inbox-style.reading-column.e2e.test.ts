import { expect, it } from "vitest";
import { readReadingColumn } from "./board-question-inbox-style-measure-test-fixture.ts";
import { withQuestionInbox } from "./board-question-inbox-style-test-fixture.ts";

// #402 验收标准 1：问题列表在宽屏下是居中的阅读列，问题页主区容器不画边框。
const READING_COLUMN_MAX_PX = 720;
const SIDE_GAP_TOLERANCE_PX = 2;

it("#402 验收标准 1（阅读列）：1440×900 时问题列表宽不超过 720px、左右留白相等（差 ≤2px），问题页主区容器边框宽 0", async () => {
  await withQuestionInbox(["zh-CN"], async ({ page }) => {
    const column = await readReadingColumn(page);
    expect(column.listWidth, "问题列表宽度不超过 720px").toBeLessThanOrEqual(READING_COLUMN_MAX_PX);
    expect(
      Math.abs(column.leftGap - column.rightGap),
      `问题列表左右留白相等（左 ${String(column.leftGap)}px，右 ${String(column.rightGap)}px）`,
    ).toBeLessThanOrEqual(SIDE_GAP_TOLERANCE_PX);
    expect(column.viewBorders, "问题页主区容器四边边框宽 0（上、右、下、左）").toEqual([0, 0, 0, 0]);
  });
});
