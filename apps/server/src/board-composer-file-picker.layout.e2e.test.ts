import { expect, it } from "vitest";
import { z } from "zod";
import {
  commandList,
  readComposer,
  readPickerGeometry,
  typeInComposer,
} from "./board-composer-slash-picker-page-test-fixture.ts";
import { REPO_FILES, withFileBoard } from "./board-composer-file-picker-test-fixture.ts";
import { insertedFor, nameTail, waitForFiles } from "./board-composer-file-picker-page-test-fixture.ts";

// #517 验收标准第 9 条：位置和手机。「列表」是从 listbox 往外、不含发话框的最外一层画出来的框，「发话框」是 #401 的胶囊，
// 「消息列表」是已有的 conversation-scroll（量法沿用 #450 的页面夹具）。夹具仓库里有一条很长的路径，用来看窄屏下会不会撑出屏幕。
const WIDE = { width: 1440, height: 900 } as const;
const NARROW = { width: 360, height: 740 } as const;
const EDGE_PX = 1;
const LONG = REPO_FILES.find((path) => path.length > 100) ?? "";

it("验收 9 位置：列表出现前后消息列表的高度和位置不变，列表左右边跟发话框对齐", async () => {
  await withFileBoard({ viewport: WIDE }, async ({ page }) => {
    const before = (await page.getByTestId("conversation-scroll").boundingBox()) ?? { x: NaN, y: NaN, width: NaN, height: NaN };
    await typeInComposer(page, "@");
    await commandList(page).waitFor({ state: "visible" });
    await waitForFiles(page, (files) => files.includes("README.md"), "列表列出文件");
    const g = await readPickerGeometry(page);
    expect.soft(g.messages.top, "消息列表上沿不变").toBeCloseTo(before.y, 0);
    expect.soft(g.messages.left, "消息列表左沿不变").toBeCloseTo(before.x, 0);
    expect.soft(g.messages.height, "消息列表高度不变").toBeCloseTo(before.height, 0);
    expect.soft(g.messages.width, "消息列表宽度不变").toBeCloseTo(before.width, 0);
    expect.soft(Math.abs(g.panel.left - g.capsule.left), `列表左边跟发话框对齐（列表 ${String(g.panel.left)}，发话框 ${String(g.capsule.left)}）`).toBeLessThanOrEqual(EDGE_PX);
    expect.soft(Math.abs(g.panel.right - g.capsule.right), `列表右边跟发话框对齐（列表 ${String(g.panel.right)}，发话框 ${String(g.capsule.right)}）`).toBeLessThanOrEqual(EDGE_PX);
  });
});

it("验收 9 手机：360 像素宽下（含很长的路径）列表不超出屏幕，整页不横向溢出，用手指点能选中", async () => {
  await withFileBoard({ viewport: NARROW, touch: true }, async (board) => {
    const { page } = board;
    await typeInComposer(page, "@extremely");
    await commandList(page).waitFor({ state: "visible" });
    await waitForFiles(page, (files) => files.includes(LONG), "列表里有那条很长的路径");
    const g = await readPickerGeometry(page);
    expect.soft(g.panel.left, "列表左沿不超出屏幕").toBeGreaterThanOrEqual(-0.5);
    expect.soft(g.panel.right, "列表右沿不超出屏幕").toBeLessThanOrEqual(NARROW.width + 0.5);
    expect.soft(g.panel.top, "列表上沿不超出屏幕").toBeGreaterThanOrEqual(-0.5);
    expect.soft(g.panel.bottom, "列表下沿不超出屏幕").toBeLessThanOrEqual(NARROW.height + 0.5);
    const overflow = z.number().parse(await page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth"));
    expect.soft(overflow, "整页没有横向溢出").toBeLessThanOrEqual(1);

    await commandList(page).getByRole("option").filter({ hasText: nameTail(LONG) }).first().tap();
    await commandList(page).waitFor({ state: "hidden" });
    expect((await readComposer(page)).value, "手指点选后发话框里是那条文件的绝对路径加空格").toBe(insertedFor(board.repoRoot, LONG));
  });
});
