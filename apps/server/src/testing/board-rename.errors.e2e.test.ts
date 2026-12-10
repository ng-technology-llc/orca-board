import { join } from "node:path";
import type { Page } from "playwright-core";
import { expect, it, vi } from "vitest";
import {
  expectNameShown, folderIn, keysWrittenWith, openConversation, readShown, renameInSidebar, withRenameBoard, type RenameLayout,
} from "./board-rename-test-fixture.ts";
import { makeRepo } from "./project-other-group-test-fixture.ts";

// #459 验收第 7 条：改不成。先在看板上成功改一次名（「旧名字」），再让 herdr-core 写标签报错，改成「改不成的名」：
// 界面出一条提示（看得见的 role="alert" 或 role="status"，有文字，改名前没有），左栏和对话页头仍显示「旧名字」。
// 两种失败：本机 AI，herdr-core 回错误（invalid_params）；别的电脑 box2 上的 AI，herdr-core 连不上那台电脑（unavailable）。
// 约定见 board-rename-test-fixture.ts 开头。
const RENAME_CONTROL = /改名|重命名|起名|rename/iu;
const FAILED_NAME = "改不成的名";
const WAIT = { timeout: 5_000, interval: 50 } as const;

function layout(root: string): RenameLayout {
  return {
    terminals: [
      { address: "t1", name: null, cwd: makeRepo(join(root, "rename-alpha"), null) },
      { address: "box2/t1", name: null, cwd: folderIn(root, "remote-work") },
    ],
    machines: ["box2"],
  };
}

/** 改名失败后：出了一条改名前没有的提示，左栏和对话页头显示 `oldName`、不显示失败的名字。 */
async function expectFailureShown(page: Page, agentId: string, oldName: string, noticesBefore: readonly string[]): Promise<void> {
  await vi.waitFor(async () => {
    const shown = await readShown(page, agentId);
    const fresh = shown.notices.filter((text) => !noticesBefore.includes(text));
    expect(fresh.length, `改名失败后界面出了提示（role=alert/status 的文字：${JSON.stringify(shown.notices)}）`).toBeGreaterThan(0);
  }, WAIT);
  await expectNameShown(page, agentId, oldName, true);
  const after = await readShown(page, agentId);
  expect([after.row, after.head].filter((text) => text !== null && text.includes(FAILED_NAME)), "左栏和对话页头都没显示失败的名字").toEqual([]);
}

it("#459 标准 7 改不成（herdr-core 报错）：herdr-core 写标签回错误时，界面有提示，显示的名字不变", async () => {
  await withRenameBoard(layout, async ({ core, boot, open }) => {
    const page = await open(await boot());
    await openConversation(page, "m1:t1");
    await renameInSidebar(page, "m1:t1", "旧名字", RENAME_CONTROL);
    await expectNameShown(page, "m1:t1", "旧名字", true);
    expect(keysWrittenWith(core, "t1", "旧名字"), "第一次改名写到了 herdr-core").toHaveLength(1);

    const before = await readShown(page, "m1:t1");
    core.failLabels("t1", -32602, "invalid_params");
    await renameInSidebar(page, "m1:t1", FAILED_NAME, RENAME_CONTROL);
    await expectFailureShown(page, "m1:t1", "旧名字", before.notices);
    expect(keysWrittenWith(core, "t1", FAILED_NAME), "失败的名字确实发给过 herdr-core").toHaveLength(1);
  });
});

it("#459 标准 7 改不成（电脑连不上）：别的电脑上的 AI，herdr-core 连不上那台电脑时，界面有提示，显示的名字不变", async () => {
  await withRenameBoard(layout, async ({ core, boot, open }) => {
    const page = await open(await boot());
    await openConversation(page, "m2:t1");
    await renameInSidebar(page, "m2:t1", "旧名字", RENAME_CONTROL);
    await expectNameShown(page, "m2:t1", "旧名字", true);
    expect(keysWrittenWith(core, "box2/t1", "旧名字"), "第一次改名写到了 herdr-core").toHaveLength(1);

    const before = await readShown(page, "m2:t1");
    core.failLabels("box2/t1", -32000, "unavailable");
    await renameInSidebar(page, "m2:t1", FAILED_NAME, RENAME_CONTROL);
    await expectFailureShown(page, "m2:t1", "旧名字", before.notices);
    expect(keysWrittenWith(core, "box2/t1", FAILED_NAME), "失败的名字确实发给过 herdr-core").toHaveLength(1);
  });
});
