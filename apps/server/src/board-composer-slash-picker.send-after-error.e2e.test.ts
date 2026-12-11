import { expect, it } from "vitest";
import { clearComposer, typeInComposer, unavailableMessagePrefix } from "./board-composer-slash-picker-page-test-fixture.ts";
import { withPickerBoard } from "./board-composer-slash-picker-test-fixture.ts";

// #517 验收第 7 条打回：「/」列表出错时发出一条命令，清空后打一句话马上回车，应照常发出（主干上稳定能发出）。
// #517 改完后这一下回车时常被吞掉，现有 board-composer-slash-picker.states.e2e.test.ts「出错不挡」也因此挂。
// 一个测试里连做几轮，让偶发的吞键稳定暴露。
it("验收 7 打回：「/」出错时发出命令后，清空再打一句马上回车，每轮都照常发出", async () => {
  const message = await unavailableMessagePrefix("zh-CN");
  await withPickerBoard({ answer: () => "unavailable" }, async (board) => {
    const { page } = board;
    const expected: string[] = [];
    for (const second of ["出错也能发", "abc", "再来一句", "def"]) {
      await clearComposer(page);
      await typeInComposer(page, "/");
      await page.getByText(message).first().waitFor({ state: "visible" });
      await page.keyboard.type("grilling");
      await page.keyboard.press("Enter");
      expected.push("/grilling");
      await expect.poll(() => board.sentTexts(), { message: "命令发出去", timeout: 3_000 }).toEqual(expected);

      await clearComposer(page);
      await typeInComposer(page, second);
      await page.keyboard.press("Enter");
      expected.push(second);
      await expect.poll(() => board.sentTexts(), { message: `「${second}」马上回车也发出去`, timeout: 3_000 }).toEqual(expected);
    }
  });
});
