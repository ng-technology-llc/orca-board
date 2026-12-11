import { expect, it } from "vitest";
import { readLabelTags, readOverviewCard, readTag, readTokens, type TagLook } from "./board-row-styles-measure-test-fixture.ts";
import { LOCAL_PROJECT, OFFLINE_MACHINE, ONLINE_MACHINE, withRowStylesBoard } from "./board-row-styles-test-fixture.ts";

// #399 验收标准 4、5：总览的项目卡、机器标签、角色和组标签。在真浏览器里打开看板（1280×800）停在总览（什么都没选），
// 收起的地方都点开；左栏要量的再点 quiet-ai 打开。造的快照见 board-row-styles-test-fixture.ts 开头：
//   demo-repo 里 deep-ai 在等人（要批准）；remote-ai 在连得上的机器 box2；offline-shell 在连不上的机器 box3；
//   lead-ai 带角色 planner、组 core，busy-ai 带角色 coder。
// 机器标签按它显示的机器名找：同一行里只包着这段文字的最外层元素。

const isTransparent = (color: string): boolean => color === "transparent" || /^rgba\(.*,\s*0\)$/u.test(color);

function machineTagVerdict(tag: TagLook, style: "solid" | "dashed", dangerFg: string | null): Record<string, boolean> {
  const verdict: Record<string, boolean> = {
    找到了: tag.found,
    背景透明: isTransparent(tag.background),
    四边1px: tag.borderWidths.length === 4 && tag.borderWidths.every((w) => Math.abs(w - 1) < 0.01),
    [`四边${style}`]: tag.borderStyles.length === 4 && tag.borderStyles.every((s) => s === style),
    圆角不小于高度一半: tag.radii.length === 4 && tag.height > 0 && tag.radii.every((r) => r >= tag.height / 2 - 0.01),
  };
  if (dangerFg !== null) verdict["颜色是--color-danger-fg"] = tag.color === dangerFg;
  return verdict;
}

const allTrue = (verdict: Record<string, boolean>): Record<string, boolean> => Object.fromEntries(Object.keys(verdict).map((k) => [k, true]));

it("#399 标准 4 总览减重：有等人的 AI 的项目卡 box-shadow 为 none；项目头背景跟面板底（--color-bg-surface）相同或透明", async () => {
  await withRowStylesBoard({ locales: ["zh-CN"] }, async (board) => {
    const { surface } = await readTokens(board.page);
    const card = await readOverviewCard(board.page, LOCAL_PROJECT, "deep-ai");
    expect(card.found, "总览里找得到 demo-repo 的项目卡（同时包着标题 demo-repo 和 deep-ai 那一行的最小元素）").toBe(true);
    expect(card.shadow, "有等人的 AI（deep-ai 要批准）的项目卡没有阴影").toBe("none");
    const sameAsPanel = (bg: string): boolean => bg.endsWith(` ${surface}`) || bg.endsWith(` ${card.cardBackground}`);
    expect(card.headBackgrounds.filter((bg) => !sameAsPanel(bg)), `项目头（从标题到项目卡之间的每一层）背景透明，或跟面板底 ${surface} 相同（列出的是不符合的层和背景）`).toEqual([]);
  });
});

it("#399 标准 5 机器标签：总览和左栏里，机器标签背景透明、1px 实线边、圆角不小于自身高度一半；机器离线时边是虚线、颜色是 --color-danger-fg", async () => {
  await withRowStylesBoard({ locales: ["zh-CN"] }, async (board) => {
    const { dangerFg } = await readTokens(board.page);
    const verdicts: Record<string, unknown> = {};
    const expected: Record<string, unknown> = {};
    const measure = async (scope: "overview" | "sidebar"): Promise<void> => {
      const online = await readTag(board.page, scope, "remote-ai", ONLINE_MACHINE);
      const offline = await readTag(board.page, scope, "offline-shell", OFFLINE_MACHINE);
      const onlineVerdict = machineTagVerdict(online, "solid", null);
      const offlineVerdict = machineTagVerdict(offline, "dashed", dangerFg);
      verdicts[`${scope} 在线 ${ONLINE_MACHINE}`] = { ...onlineVerdict, 量到: online };
      verdicts[`${scope} 离线 ${OFFLINE_MACHINE}`] = { ...offlineVerdict, 量到: offline };
      expected[`${scope} 在线 ${ONLINE_MACHINE}`] = allTrue(onlineVerdict);
      expected[`${scope} 离线 ${OFFLINE_MACHINE}`] = allTrue(offlineVerdict);
    };
    await measure("overview");
    await board.open("quiet-ai");
    await measure("sidebar");
    expect(verdicts, `机器标签的样子（--color-danger-fg 是 ${dangerFg}）`).toMatchObject(expected);
  });
});

it("#399 标准 5 角色、组标签：总览和左栏里，每个角色标签、组标签四角圆角都等于 --radius-sm", async () => {
  await withRowStylesBoard({ locales: ["zh-CN"] }, async (board) => {
    const { radiusSm } = await readTokens(board.page);
    const overview = await readLabelTags(board.page, "overview");
    await board.open("quiet-ai");
    const sidebar = await readLabelTags(board.page, "sidebar");
    const describe = (tags: typeof overview): string[] => tags.map((t) => `${t.key}=${t.text}`).sort();
    expect({ 总览: describe(overview), 左栏: describe(sidebar) }, "总览显示 role=planner、group=core、role=coder；左栏按 #472 不显示分组标签，只显示 role=planner、role=coder")
      .toEqual({ 总览: ["group=core", "role=coder", "role=planner"], 左栏: ["role=coder", "role=planner"] });
    const wrong = [...overview.map((t) => ({ ...t, where: "总览" })), ...sidebar.map((t) => ({ ...t, where: "左栏" }))]
      .filter((t) => t.radii.length !== 4 || t.radii.some((r) => Math.abs(r - radiusSm) >= 0.01))
      .map((t) => `${t.where} ${t.key}=${t.text}: ${t.radii.join("/")}px`);
    expect(wrong, `角色、组标签圆角等于 --radius-sm（${String(radiusSm)}px）`).toEqual([]);
  });
});
