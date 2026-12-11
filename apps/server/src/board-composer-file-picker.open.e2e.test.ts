import { expect, it } from "vitest";
import {
  clearComposer,
  commandList,
  readComposer,
  typeInComposer,
} from "./board-composer-slash-picker-page-test-fixture.ts";
import {
  IGNORED_FILES,
  REPO_FILES,
  withFileBoard,
} from "./board-composer-file-picker-test-fixture.ts";
import {
  matchesInOrder,
  openWithFile,
  waitForFiles,
} from "./board-composer-file-picker-page-test-fixture.ts";

// #517 验收标准第 1、4、8 条：打 @ 弹出、越打越窄；关掉；agy 的 AI 也弹。列文件接口放行给真后台，后台在临时目录里的真 git 仓库上跑 git。
// 第 7 条（「/」不变）不另写测试：靠现有的 board-composer-slash-picker.*.e2e.test.ts 全绿、且没被改弱。
const README = "README.md";
const COMPOSER_BOX = "src/components/ComposerBox.tsx";
const COMP_FILES: readonly string[] = REPO_FILES.filter((path) => matchesInOrder(path, "comp"));

it("验收 1 打 @ 弹出、越打越窄：空发话框打 @ 弹出仓库里的文件；接着打 comp 只剩匹配的文件；.gitignore 挡掉的文件始终不出现", async () => {
  await withFileBoard({}, async ({ page }) => {
    expect((await readComposer(page)).value, "发话框一开始是空的").toBe("");
    await typeInComposer(page, "@");
    await commandList(page).waitFor({ state: "visible" });
    const all = await waitForFiles(page, (files) => files.includes(README) && files.includes(COMPOSER_BOX), "只打 @ 时列表里有仓库里的文件（README.md、ComposerBox.tsx）");
    for (const ignored of IGNORED_FILES) expect.soft(all, `只打 @ 时 .gitignore 挡掉的 ${ignored} 不出现`).not.toContain(ignored);

    await page.keyboard.type("comp");
    const narrowed = await waitForFiles(
      page, (files) => files.length > 0 && !files.includes(README) && files.includes(COMPOSER_BOX), "打 @comp 后列表变窄：README.md 没了、ComposerBox.tsx 还在",
    );
    expect.soft(narrowed.filter((f) => f === null || !COMP_FILES.includes(f)), "@comp 列表里只有路径能按顺序对上 comp 的仓库文件").toEqual([]);
    expect.soft(narrowed.length, "@comp 的条数比只打 @ 时少").toBeLessThan(all.length);
    for (const ignored of IGNORED_FILES) expect.soft(narrowed, `@comp 时 .gitignore 挡掉的 ${ignored} 不出现（名字里有 comp）`).not.toContain(ignored);
  });
});

it("验收 1 前面有字也弹：「你好 @comp」弹出列表", async () => {
  await withFileBoard({}, async ({ page }) => {
    await openWithFile(page, "你好 @comp", COMPOSER_BOX);
    const composer = await readComposer(page);
    expect.soft(composer.value, "文字原样在发话框里").toBe("你好 @comp");
    expect.soft(composer.expanded, "发话框标成展开").toBe("true");
  });
});

it("验收 1 邮箱不弹：「a@b.com」不弹列表；同一页面清空后打 @ 会弹（对照）", async () => {
  await withFileBoard({}, async ({ page }) => {
    await typeInComposer(page, "a@b.com");
    const composer = await readComposer(page);
    expect.soft(composer.value, "文字打进去了").toBe("a@b.com");
    expect.soft(await commandList(page).count(), "a@b.com 不弹列表").toBe(0);
    expect.soft(composer.expanded, "发话框没有标成展开").not.toBe("true");

    await clearComposer(page);
    await typeInComposer(page, "@");
    await commandList(page).waitFor({ state: "visible" });
  });
});

it("验收 4 关掉：Esc 关掉、文字不变；打空格关掉；删掉 @ 关掉", async () => {
  await withFileBoard({}, async ({ page }) => {
    await openWithFile(page, "看 @comp", COMPOSER_BOX);
    await page.keyboard.press("Escape");
    await commandList(page).waitFor({ state: "hidden" });
    expect.soft((await readComposer(page)).value, "Esc 后文字不变").toBe("看 @comp");
    expect.soft((await readComposer(page)).expanded, "Esc 后发话框不再标成展开").not.toBe("true");

    await openWithFile(page, "看 @comp", COMPOSER_BOX);
    await page.keyboard.type(" ");
    await commandList(page).waitFor({ state: "hidden" });
    expect.soft((await readComposer(page)).value, "打了空格").toBe("看 @comp ");

    await openWithFile(page, "看 @c", COMPOSER_BOX);
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    expect.soft((await readComposer(page)).value, "@ 和后面的字删掉了").toBe("看 ");
    await commandList(page).waitFor({ state: "hidden" });
  });
});

it("验收 8 哪家都行：agy 的 AI 对话页里打 @ 也弹出文件列表，列文件接口问的是这个 AI", async () => {
  await withFileBoard({ startAgent: "agy" }, async (board) => {
    const { page } = board;
    await typeInComposer(page, "@");
    await commandList(page).waitFor({ state: "visible" });
    await waitForFiles(page, (files) => files.includes(README), "agy 的对话里打 @ 列出仓库里的文件");
    expect(board.filesCalls().some((c) => c.agentId === board.agentId("agy")), "列文件接口收到了 agy 这个 AI 的请求").toBe(true);
  });
});
