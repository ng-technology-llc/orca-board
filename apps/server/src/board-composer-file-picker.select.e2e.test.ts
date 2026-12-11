import { expect, it } from "vitest";
import {
  commandList,
  readComposer,
  typeInComposer,
} from "./board-composer-slash-picker-page-test-fixture.ts";
import { withFileBoard, type FileBoard } from "./board-composer-file-picker-test-fixture.ts";
import {
  baseName,
  insertedFor,
  openWithFile,
  readFileOptions,
  waitForFiles,
} from "./board-composer-file-picker-page-test-fixture.ts";

// #517 验收标准第 2、3 条：三种选中方式插进绝对路径（仓库根 + / + 路径，带空白加双引号，后跟一个空格），什么都不发；
// 再回车，发话接口收到的就是发话框里这段文字。第 3 条：AI 的工作目录是仓库里的子目录时仍列整个仓库、插的仍是对的绝对路径。
// 列文件接口放行给真后台，仓库根取临时目录的真路径（和后台用 git 求出来的一样）。
const COMPOSER_BOX = "src/components/ComposerBox.tsx";
const SPACED = "docs/my notes/plan draft.md";

/** 选中后：发话框里是 before + 插入 + after，光标紧跟在插入的那段后面，列表关掉，没发话；再回车发出这段文字。 */
async function expectInsertedThenSend(board: FileBoard, how: string, parts: { before: string; path: string; after: string }): Promise<void> {
  const { page } = board;
  const inserted = insertedFor(board.repoRoot, parts.path);
  const expected = `${parts.before}${inserted}${parts.after}`;
  await commandList(page).waitFor({ state: "hidden" });
  const after = await readComposer(page);
  expect.soft(after.value, `${how}后 @ 和打的字换成了绝对路径加一个空格，前后文字不变`).toBe(expected);
  const caret = parts.before.length + inserted.length;
  expect.soft([after.selectionStart, after.selectionEnd], `${how}后光标在插入的路径（和空格）后面`).toEqual([caret, caret]);
  expect.soft(after.focused, `${how}后焦点还在发话框`).toBe(true);
  expect.soft(after.expanded, `${how}后发话框不再标成展开`).not.toBe("true");
  expect.soft(board.sentTexts(), `${how}后什么都没发出去`).toEqual([]);

  await page.keyboard.press("Enter");
  await expect.poll(() => board.sentTexts().length, { message: `${how}后再按回车才发出`, timeout: 3_000 }).toBe(1);
  expect(board.sentTexts().map((t) => t.trim()), `${how}后再按回车，发话接口收到的就是发话框里那段文字`).toEqual([expected.trim()]);
}

it("验收 2 选中（方向键 + 回车）：「看看 @comp 再说」里用方向键挑 ComposerBox.tsx 回车，换成它的绝对路径加空格，前后文字不变；再回车发出", async () => {
  await withFileBoard({}, async (board) => {
    const { page } = board;
    await typeInComposer(page, "看看  再说");
    for (let i = 0; i < " 再说".length; i += 1) await page.keyboard.press("ArrowLeft");
    await page.keyboard.type("@comp");
    await commandList(page).waitFor({ state: "visible" });
    await waitForFiles(page, (files) => files.includes(COMPOSER_BOX) && !files.includes("README.md"), "打 @comp 后列表里有 ComposerBox.tsx");

    const start = await readFileOptions(page);
    const target = start.options.findIndex((o) => o.file === COMPOSER_BOX);
    for (let guard = 0; guard < start.options.length * 2; guard += 1) {
      const now = (await readFileOptions(page)).highlightedIndex;
      if (now === target) break;
      await page.keyboard.press(now < target ? "ArrowDown" : "ArrowUp");
    }
    expect((await readFileOptions(page)).highlightedIndex, "方向键能把高亮移到 ComposerBox.tsx").toBe(target);
    await page.keyboard.press("Enter");
    await expectInsertedThenSend(board, "方向键 + 回车选中", { before: "看看 ", path: COMPOSER_BOX, after: " 再说" });
  });
});

it("验收 2 选中（Tab）：「你好 @ComposerBox」按 Tab 选中，换成绝对路径加空格；再回车发出", async () => {
  await withFileBoard({}, async (board) => {
    await openWithFile(board.page, "你好 @ComposerBox", COMPOSER_BOX);
    const files = await waitForFiles(board.page, (shown) => shown.length === 1, "@ComposerBox 只剩一条");
    expect(files, "@ComposerBox 只剩 ComposerBox.tsx 一条").toEqual([COMPOSER_BOX]);
    await board.page.keyboard.press("Tab");
    await expectInsertedThenSend(board, "Tab 选中", { before: "你好 ", path: COMPOSER_BOX, after: "" });
  });
});

it("验收 2 选中（鼠标点）：打 @comp 用鼠标点 ComposerBox.tsx，换成绝对路径加空格；再回车发出", async () => {
  await withFileBoard({}, async (board) => {
    await openWithFile(board.page, "@comp", COMPOSER_BOX);
    expect((await readFileOptions(board.page)).options.map((o) => o.file), "@comp 列表里有 ComposerBox.tsx").toContain(COMPOSER_BOX);
    await commandList(board.page).getByRole("option").filter({ hasText: baseName(COMPOSER_BOX) }).first().click();
    await expectInsertedThenSend(board, "鼠标点选中", { before: "", path: COMPOSER_BOX, after: "" });
  });
});

it("验收 2 路径带空格：选中 docs/my notes/plan draft.md，插进去的绝对路径用双引号括起来，后跟一个空格；再回车发出", async () => {
  await withFileBoard({}, async (board) => {
    await openWithFile(board.page, "@plandraft", SPACED);
    await commandList(board.page).getByRole("option").filter({ hasText: baseName(SPACED) }).first().click();
    await expectInsertedThenSend(board, "选中带空格的路径", { before: "", path: SPACED, after: "" });
    expect(insertedFor(board.repoRoot, SPACED).startsWith('"'), "（对照）期望值本身带双引号").toBe(true);
  });
});

it("验收 3 AI 换了目录：工作目录是仓库里的 packages/app 时，打 @ 仍列整个仓库，选中插进去的是仓库根下的绝对路径", async () => {
  await withFileBoard({ startAgent: "sub" }, async (board) => {
    const { page } = board;
    await typeInComposer(page, "@");
    await commandList(page).waitFor({ state: "visible" });
    await waitForFiles(page, (files) => files.includes("README.md") && files.includes(COMPOSER_BOX), "子目录里的 AI 打 @ 也列出 packages/app 以外的文件（README.md、ComposerBox.tsx）");
    expect(board.filesCalls().every((c) => c.agentId === board.agentId("sub")), "列文件接口问的是 file-sub 这个 AI").toBe(true);

    await openWithFile(page, "@ComposerBox", COMPOSER_BOX);
    await commandList(page).getByRole("option").filter({ hasText: baseName(COMPOSER_BOX) }).first().click();
    await expectInsertedThenSend(board, "子目录里的 AI 选中", { before: "", path: COMPOSER_BOX, after: "" });
  });
});
