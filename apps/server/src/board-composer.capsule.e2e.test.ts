import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import { z } from "zod";
import {
  COMPOSER_BROWSER_HELPERS,
  findSeparatorsAboveCapsule,
  readComposerGeometry,
  settleFrames,
  withComposerBoard,
  type ComposerLocale,
} from "./board-composer-test-fixture.ts";

// #401 验收标准第 1、2、3 条（1440×900）：胶囊发话框、圆形按钮、输入框自动长高。只量浏览器里看得到的位置、
// 尺寸、算出来的样式、读屏名字和点了以后终端收到了什么。
const WIDE = { width: 1440, height: 900 } as const;
const READING_COL_PX = 720; // --size-reading-col
const COMPOSER_BTN_PX = 32; // --size-composer-btn
const TEXTAREA_MAX_PX = 180;
const OLD_NAMES: Readonly<Record<ComposerLocale, { readonly addImage: string; readonly send: string }>> = {
  "zh-CN": { addImage: "选择要附带的图片", send: "发送" },
  en: { addImage: "Choose images to attach", send: "Send" },
};

const ButtonShapeSchema = z.object({ width: z.number(), height: z.number(), minCornerRadius: z.number() });
type ButtonShape = z.infer<typeof ButtonShapeSchema>;

async function readButtonShape(page: Page, testId: string): Promise<ButtonShape> {
  await settleFrames(page);
  const raw: unknown = await page.evaluate(`(() => {${COMPOSER_BROWSER_HELPERS}
    const el = byTestId(${JSON.stringify(testId)});
    if (el === null) throw new Error("missing ${testId}");
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    const toPx = (v, basis) => v.endsWith("%") ? (parseFloat(v) / 100) * basis : parseFloat(v);
    const corner = (value) => {
      const [h, v = h] = value.trim().split(/\\s+/);
      return Math.min(toPx(h, r.width), toPx(v, r.height));
    };
    const corners = [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius].map(corner);
    return { width: r.width, height: r.height, minCornerRadius: Math.min(...corners) };
  })()`);
  return ButtonShapeSchema.parse(raw);
}

const TextareaStateSchema = z.object({
  resize: z.string(), height: z.number(), scrollTop: z.number(), scrollHeight: z.number(), clientHeight: z.number(),
});
type TextareaState = z.infer<typeof TextareaStateSchema>;

async function readTextarea(page: Page): Promise<TextareaState> {
  await settleFrames(page);
  const raw: unknown = await page.evaluate(`(() => {${COMPOSER_BROWSER_HELPERS}
    const el = byTestId("composer-textarea");
    if (el === null) throw new Error("missing composer-textarea");
    return {
      resize: getComputedStyle(el).resize, height: el.getBoundingClientRect().height,
      scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
    };
  })()`);
  return TextareaStateSchema.parse(raw);
}

const linesOf = (count: number): string => [...Array(count).keys()].map((i) => `第 ${String(i + 1)} 行`).join("\n");

it("验收 1 胶囊：1440×900 时发话框宽不超过 720px、在主区左右留白相等（差不超过 2px），胶囊上方没有横跨主区的分隔线", async () => {
  await withComposerBoard({ viewport: WIDE, locales: ["zh-CN"] }, async ({ page }) => {
    const g = await readComposerGeometry(page);
    expect.soft(g.capsule.width, `发话框宽度不超过 ${String(READING_COL_PX)}px`).toBeLessThanOrEqual(READING_COL_PX + 0.5);
    const leftGap = g.capsule.left - g.main.left;
    const rightGap = g.main.right - g.capsule.right;
    expect.soft(Math.abs(leftGap - rightGap), `发话框在主区左右留白相等（左 ${leftGap.toFixed(1)}px，右 ${rightGap.toFixed(1)}px）`)
      .toBeLessThanOrEqual(2);
    expect.soft(await findSeparatorsAboveCapsule(page, g), "胶囊上方 80px 内没有横跨主区的分隔线").toEqual([]);
  });
});

it("验收 2 按钮尺寸：加图、发送两个按钮宽高都等于 32px、是圆形（圆角不小于 16px）", async () => {
  await withComposerBoard({ viewport: WIDE, locales: ["zh-CN"] }, async ({ page }) => {
    for (const testId of ["composer-add-image-button", "composer-send-button"]) {
      const shape = await readButtonShape(page, testId);
      expect.soft(shape.width, `${testId} 宽 ${String(COMPOSER_BTN_PX)}px`).toBeCloseTo(COMPOSER_BTN_PX, 0);
      expect.soft(shape.height, `${testId} 高 ${String(COMPOSER_BTN_PX)}px`).toBeCloseTo(COMPOSER_BTN_PX, 0);
      expect.soft(shape.minCornerRadius, `${testId} 四个圆角都不小于 ${String(COMPOSER_BTN_PX / 2)}px`)
        .toBeGreaterThanOrEqual(COMPOSER_BTN_PX / 2 - 0.01);
    }
  });
});

it("验收 2 可读名字：中英文下加图、发送两个按钮的可读名字照旧（防改坏）", async () => {
  await withComposerBoard({ viewport: WIDE, locales: ["zh-CN", "en"] }, async ({ page }, locale) => {
    for (const [testId, name] of [["composer-add-image-button", OLD_NAMES[locale].addImage], ["composer-send-button", OLD_NAMES[locale].send]] as const) {
      const byName = page.getByRole("button", { name, exact: true });
      await expect.poll(() => byName.count(), { message: `${locale} 下有且只有一个可读名字为「${name}」的按钮`, timeout: 2_000 }).toBe(1);
      expect(await byName.getAttribute("data-testid"), `${locale}「${name}」就是 ${testId}`).toBe(testId);
    }
  });
});

it("验收 2 发送可用性：空框时发送按钮停用，输入一个字后可用，点了照旧发出去（防改坏）", async () => {
  await withComposerBoard({ viewport: WIDE, locales: ["zh-CN"] }, async (board) => {
    const send = board.page.getByTestId("composer-send-button");
    expect(await send.isDisabled(), "空框时发送按钮停用").toBe(true);
    await board.page.getByTestId("composer-textarea").pressSequentially("好");
    await expect.poll(() => send.isDisabled(), { message: "输入一个字后发送按钮可用", timeout: 2_000 }).toBe(false);
    await send.click();
    await expect.poll(() => board.sentToTerminal(), { message: "点发送后终端收到这个字", timeout: 3_000 }).toEqual(["好"]);
  });
});

it("验收 3 自动长高：输入框 resize 为 none；一行字比 5 行矮；30 行时高度不超过 180px 且能滚动", async () => {
  await withComposerBoard({ viewport: WIDE, locales: ["zh-CN"] }, async ({ page }) => {
    const textarea = page.getByTestId("composer-textarea");
    expect.soft((await readTextarea(page)).resize, "输入框不能手动拖高（resize: none）").toBe("none");

    await textarea.fill("一行字");
    const oneLine = await readTextarea(page);
    await textarea.fill(linesOf(5));
    const fiveLines = await readTextarea(page);
    expect.soft(oneLine.height, `一行字时（${oneLine.height.toFixed(1)}px）比 5 行后（${fiveLines.height.toFixed(1)}px）矮`)
      .toBeLessThan(fiveLines.height - 0.5);

    await textarea.fill(linesOf(30));
    const thirtyLines = await readTextarea(page);
    expect.soft(thirtyLines.height, `30 行后高度不超过 ${String(TEXTAREA_MAX_PX)}px`).toBeLessThanOrEqual(TEXTAREA_MAX_PX + 0.5);
    expect(thirtyLines.scrollHeight, "30 行后内容比框高").toBeGreaterThan(thirtyLines.clientHeight);
    await page.evaluate(`(() => { document.querySelector('[data-testid="composer-textarea"]').scrollTop = 0; })()`);
    await textarea.hover();
    await page.mouse.wheel(0, 400);
    await expect.poll(async () => (await readTextarea(page)).scrollTop, { message: "30 行后滚轮能滚动输入框", timeout: 2_000 })
      .toBeGreaterThan(0);
  });
});
