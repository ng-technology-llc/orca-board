import { join } from "node:path";
import { expect, it } from "vitest";
import {
  expectNameShown, keysWrittenWith, openConversation, readShown, renameInSidebar, withRenameBoard, type RenameLayout,
} from "./board-rename-test-fixture.ts";
import { makeRepo } from "./project-other-group-test-fixture.ts";

// #459 验收第 4、6 条：名字在终端标签里，别处改了看板跟着变；改成空就清掉标签、回到默认取法。
// 约定见 board-rename-test-fixture.ts 开头。名字用的标签键不在测试里写死：先在看板上改一次名，从后台发给 herdr-core 的
// 写标签请求里认出是哪个键（值等于新名字的那个），再用这个键在 herdr-core 那头改。
//
// 摆的终端（本机 m1，仓库 rename-alpha）：t1 herdr-core 没给名字、没有标签；t2 herdr-core 给的名字是 t2，
// 带 Herdr 标签页名 where=修登录页。
const RENAME_CONTROL = /改名|重命名|起名|rename/iu;
const WHERE = "修登录页";
const DEFAULT_ALPHA = /claude[^·]*·\s*rename-alpha/iu;

function layout(root: string): RenameLayout {
  const alpha = makeRepo(join(root, "rename-alpha"), null);
  return {
    terminals: [
      { address: "t1", name: null, cwd: alpha },
      { address: "t2", name: "t2", cwd: alpha, labels: { where: WHERE } },
    ],
  };
}

it("#459 标准 4 别处改了跟着变：在 herdr-core 那头直接改名字标签，左栏和对话页头跟着显示新值（看板改过名的、没改过的都一样）", async () => {
  await withRenameBoard(layout, async ({ core, boot, open }) => {
    const page = await open(await boot());
    await openConversation(page, "m1:t1");
    await renameInSidebar(page, "m1:t1", "看板起的名", RENAME_CONTROL);
    await expectNameShown(page, "m1:t1", "看板起的名", true);
    const [key] = keysWrittenWith(core, "t1", "看板起的名");
    expect(key, `看板改名时给 t1 写了名字标签（收到的写标签请求：${JSON.stringify(core.labelCalls)}）`).toBeDefined();
    const nameKey = key ?? "";

    core.setLabelsElsewhere("t1", { ...core.labelsOf("t1"), [nameKey]: "别处改的名" });
    await expectNameShown(page, "m1:t1", "别处改的名", true);

    core.setLabelsElsewhere("t2", { ...core.labelsOf("t2"), [nameKey]: "别处起的名" });
    await expectNameShown(page, "m1:t2", "别处起的名", false);
    await openConversation(page, "m1:t2");
    await expectNameShown(page, "m1:t2", "别处起的名", true);
  });
});

it("#459 标准 6 清掉：名字改成空，回到第 5 条的默认取法（有 Herdr 标签页名显示它，没有显示「哪家 AI · 文件夹名」），名字标签被清掉", async () => {
  await withRenameBoard(layout, async ({ core, boot, open }) => {
    const page = await open(await boot());

    await openConversation(page, "m1:t2");
    await renameInSidebar(page, "m1:t2", "临时名", RENAME_CONTROL);
    await expectNameShown(page, "m1:t2", "临时名", true);
    const [key] = keysWrittenWith(core, "t2", "临时名");
    expect(key, `看板改名时给 t2 写了名字标签（收到的写标签请求：${JSON.stringify(core.labelCalls)}）`).toBeDefined();
    const nameKey = key ?? "";

    await renameInSidebar(page, "m1:t2", "", RENAME_CONTROL);
    await expectNameShown(page, "m1:t2", WHERE, true);
    const t2 = await readShown(page, "m1:t2");
    expect([t2.row, t2.head].filter((text) => text !== null && text.includes("临时名")), "清掉后左栏和页头都不再显示「临时名」").toEqual([]);
    expect(core.labelsOf("t2"), `t2 的名字标签 ${nameKey} 被清掉`).not.toHaveProperty([nameKey]);
    expect(core.labelsOf("t2")["where"], "Herdr 标签页名没被动").toBe(WHERE);

    await openConversation(page, "m1:t1");
    await renameInSidebar(page, "m1:t1", "又一个临时名", RENAME_CONTROL);
    await expectNameShown(page, "m1:t1", "又一个临时名", true);
    await renameInSidebar(page, "m1:t1", "", RENAME_CONTROL);
    await expectNameShown(page, "m1:t1", DEFAULT_ALPHA, true);
    const t1 = await readShown(page, "m1:t1");
    expect([t1.row, t1.head].filter((text) => text !== null && text.includes("又一个临时名")), "清掉后左栏和页头都不再显示「又一个临时名」").toEqual([]);
    expect(core.labelsOf("t1"), `t1 的名字标签 ${nameKey} 被清掉`).not.toHaveProperty([nameKey]);
  });
});
