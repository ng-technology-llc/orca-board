import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import {
  clearComposer,
  commandList,
  readOptions,
  typeInComposer,
} from "./board-composer-slash-picker-page-test-fixture.ts";
import {
  PICKER_COMMANDS,
  withPickerBoard,
} from "./board-composer-slash-picker-test-fixture.ts";

// #450 验收标准第 2 条：边打边筛。夹具清单按这个顺序从接口回：audit（名字对不上 review，描述里有 Reviewer）、
// superpowers:brainstorming、review-pr、code-review、compact（内置）、grilling、review（整名相同）。
const NAMES = PICKER_COMMANDS.map((c) => c.name);

async function namesShownFor(page: Page, typed: string): Promise<readonly (string | null)[]> {
  await clearComposer(page);
  await typeInComposer(page, typed);
  await commandList(page).waitFor({ state: "visible" });
  await page.getByRole("option").first().waitFor({ state: "visible" });
  return (await readOptions(page, NAMES)).options.map((o) => o.name);
}

it("验收 2 边打边筛：/gri 有 grilling 没有 code-review；/review 有 code-review（名字里的词）；大小写不同也能筛出", async () => {
  await withPickerBoard({}, async ({ page }) => {
    const gri = await namesShownFor(page, "/gri");
    expect.soft(gri, "/gri 列表里有 grilling").toContain("grilling");
    expect.soft(gri, "/gri 列表里没有 code-review").not.toContain("code-review");

    const review = await namesShownFor(page, "/review");
    expect.soft(review, "/review 列表里有 code-review（名字里按 - 分开的词从开头匹配）").toContain("code-review");

    const upper = await namesShownFor(page, "/GRI");
    expect.soft(upper, "/GRI（大小写不同）也筛出 grilling").toContain("grilling");
    const mixed = await namesShownFor(page, "/Review");
    expect.soft(mixed, "/Review（大小写不同）也筛出 code-review").toContain("code-review");
  });
});

it("验收 2 边打边筛：/review 时整名相同的 review 排第一，只有描述里有 Reviewer 的 audit 排在名字对上的后面", async () => {
  await withPickerBoard({}, async ({ page }) => {
    const shown = await namesShownFor(page, "/review");
    expect(shown[0], `整名相同的 review 排第一（实际顺序：${shown.join("、")}）`).toBe("review");
    const auditAt = shown.indexOf("audit");
    expect(auditAt, `描述里有 Reviewer 的 audit 也在列表里（实际：${shown.join("、")}）`).toBeGreaterThanOrEqual(0);
    for (const nameMatch of ["review", "review-pr", "code-review"]) {
      const at = shown.indexOf(nameMatch);
      expect.soft(at, `名字对上的 ${nameMatch} 在列表里`).toBeGreaterThanOrEqual(0);
      expect.soft(auditAt, `audit（只有描述对上）排在名字对上的 ${nameMatch} 后面（实际：${shown.join("、")}）`).toBeGreaterThan(at);
    }
  });
});

it("验收 2 没有匹配：显示「没有匹配的命令」，这时按回车文字照常发出去，发话接口收到的就是打的字", async () => {
  await withPickerBoard({}, async (board) => {
    const { page } = board;
    await typeInComposer(page, "/zzzq");
    await page.getByText("没有匹配的命令").waitFor({ state: "visible" });
    expect(board.sentTexts(), "回车前还没发").toEqual([]);
    await page.keyboard.press("Enter");
    await expect.poll(() => board.sentTexts(), { message: "回车后发话接口收到 /zzzq", timeout: 3_000 }).toEqual(["/zzzq"]);
  });
});
