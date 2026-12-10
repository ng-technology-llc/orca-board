import { join } from "node:path";
import { expect, it } from "vitest";
import { ADDRESS_PATTERN, expectNameShown, openConversation, withRenameBoard, type RenameLayout, type Shown } from "./board-rename-test-fixture.ts";
import { makeRepo } from "./project-other-group-test-fixture.ts";

// #459 验收第 5 条：没起名的对话窗口。有 Herdr 标签页名（终端标签 where）时显示它；没有时显示「哪家 AI · 文件夹名」
// （哪家 AI 认 Claude 字样、中间是「·」、后面是终端所在文件夹名，具体写法看词典）。左栏、对话页头、页面上所有读屏文字
// （aria-label）里都不出现终端地址（t2、t13p、m1:t2 这类）。约定见 board-rename-test-fixture.ts 开头。
//
// 摆的终端（都是 Claude Code、都没起名）：t2 herdr-core 给的名字是 t2，带 where=修登录页，在仓库 rename-alpha；
// t1 herdr-core 没给名字，在 rename-alpha；t13 herdr-core 给的名字是 t13p，在仓库 rename-beta。
const WHERE = "修登录页";

function layout(root: string): RenameLayout {
  const alpha = makeRepo(join(root, "rename-alpha"), null);
  const beta = makeRepo(join(root, "rename-beta"), null);
  return {
    terminals: [
      { address: "t1", name: null, cwd: alpha },
      { address: "t2", name: "t2", cwd: alpha, labels: { where: WHERE } },
      { address: "t13", name: "t13p", cwd: beta },
    ],
  };
}

/** 左栏行、对话页头、每条 aria-label 里像终端地址的文字（应当一条都没有）。 */
function addressesIn(shown: Shown): readonly string[] {
  const texts = [`左栏行：${shown.row ?? ""}`, `对话页头：${shown.head ?? ""}`, ...shown.ariaLabels.map((label) => `aria-label：${label}`)];
  return texts.filter((text) => ADDRESS_PATTERN.test(text));
}

it("#459 标准 5 没起名的：有 Herdr 标签页名时显示它，没有时显示「哪家 AI · 文件夹名」；左栏、对话页头、aria-label 里都不出现终端地址", async () => {
  await withRenameBoard(layout, async ({ boot, open }) => {
    const page = await open(await boot());
    const cases = [
      { id: "m1:t2", name: WHERE },
      { id: "m1:t1", name: /claude[^·]*·\s*rename-alpha/iu },
      { id: "m1:t13", name: /claude[^·]*·\s*rename-beta/iu },
    ] as const;
    for (const { id, name } of cases) {
      await openConversation(page, id);
      const shown = await expectNameShown(page, id, name, true);
      expect(addressesIn(shown), `打开 ${id} 时页面上不出现终端地址`).toEqual([]);
    }
  });
});
