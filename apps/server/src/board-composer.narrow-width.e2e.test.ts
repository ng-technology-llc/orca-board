import { expect, it } from "vitest";
import { z } from "zod";
import { boxesOverlap, readComposerGeometry, withComposerBoard } from "./board-composer-test-fixture.ts";

// #401 验收标准第 6 条（390×844）：窄屏下胶囊不超出屏幕、两个按钮和输入框互不重叠，照旧能发。
const NARROW = { width: 390, height: 844 } as const;

it("验收 6 窄屏：390×844 时发话框不超出屏幕、加图和发送按钮与输入框互不重叠，照旧能发（防改坏）", async () => {
  await withComposerBoard({ viewport: NARROW, locales: ["zh-CN"] }, async (board) => {
    const { page } = board;
    const g = await readComposerGeometry(page);
    for (const [label, b] of [["发话框", g.capsule], ["加图按钮", g.addImage], ["输入框", g.textarea], ["发送按钮", g.send]] as const) {
      expect.soft(b.left, `${label}左沿不超出屏幕`).toBeGreaterThanOrEqual(-0.5);
      expect.soft(b.right, `${label}右沿不超出屏幕`).toBeLessThanOrEqual(NARROW.width + 0.5);
    }
    const pageOverflow = z.number().parse(await page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth"));
    expect.soft(pageOverflow, "整页没有横向溢出").toBeLessThanOrEqual(1);
    expect.soft(boxesOverlap(g.addImage, g.textarea), "加图按钮与输入框不重叠").toBe(false);
    expect.soft(boxesOverlap(g.send, g.textarea), "发送按钮与输入框不重叠").toBe(false);
    expect.soft(boxesOverlap(g.addImage, g.send), "加图与发送按钮不重叠").toBe(false);

    await page.getByTestId("composer-textarea").fill("窄屏发话");
    await page.getByTestId("composer-send-button").click();
    await expect.poll(() => board.sentToTerminal(), { message: "窄屏下点发送后终端收到这句话", timeout: 3_000 }).toEqual(["窄屏发话"]);
  });
});
