// @vitest-environment happy-dom
import { enMessages, type Locale } from "@orca-board/i18n";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  ALPHA,
  ALPHA_ID,
  BETA,
  BETA_ID,
  GAMMA,
  GAMMA_ID,
  OPEN_AGENT,
  OTHER_NAME,
  chooseFilter,
  conversationListShown,
  expandedOf,
  issuesPage,
  keysWithValue,
  openBoardWithConversation,
  openIssuesPage,
  pageTexts,
  panelOf,
  readFilter,
  selectedTreeItem,
  setViewportWidth,
  tabNamed,
  tabsOf,
  textOf,
  toggleOf,
} from "./sidebar-issues-test-fixture.tsx";

// #532 验收标准 1–5、7（组件测试，宽屏 1280px）：左栏标签条接通「对话」「工单」两页，工单页上有按项目筛选的控件。
// 造的看板和读法见 sidebar-issues-test-fixture.tsx。
// 手机宽度（第 6 条）在真浏览器里量，见 apps/server/src/board-sidebar-issues-tab.narrow-width.e2e.test.ts。

afterEach(() => {
  cleanup();
  setViewportWidth(1024);
});

interface TabsSeen {
  readonly labels: string[];
  readonly selected: (string | null)[];
  readonly listShown: boolean;
  readonly issuesShown: boolean;
}

async function readDefaultTabs(locale: Locale): Promise<TabsSeen> {
  const { sidebar } = await openBoardWithConversation(locale);
  const seen = {
    labels: tabsOf(sidebar).map(textOf),
    selected: tabsOf(sidebar).map((el) => el.getAttribute("aria-selected")),
    listShown: conversationListShown(sidebar),
    issuesShown: issuesPage(sidebar) !== null,
  };
  cleanup();
  return seen;
}

it("#532 第 1 条（按 #546 第 1 条更新）：左栏标签条有「对话」「工单」「CI」三个标签（英文界面为词典里的英文），默认选中「对话」，下面照旧是对话列表", async () => {
  const zh = await readDefaultTabs("zh-CN");
  const en = await readDefaultTabs("en");
  const defaults = { selected: ["true", "false", "false"], listShown: true, issuesShown: false };
  expect(zh, "中文：依次是对话、工单、CI；默认选中对话，下面是对话列表、没有工单页").toEqual({ labels: ["对话", "工单", "CI"], ...defaults });
  expect({ ...en, labels: en.labels.length }, "英文：三个标签，默认同上").toEqual({ labels: 3, ...defaults });
  expect(en.labels[0], "英文「对话」标签照旧").toBe(enMessages["board.sidebar_tab_conversations"]);
  const enIssues = en.labels[1] ?? "";
  expect(enIssues, "英文界面的「工单」标签是英文词").toMatch(/^[A-Za-z][A-Za-z -]*$/u);
  const zhKeys = keysWithValue("zh-CN", "工单");
  expect(keysWithValue("en", enIssues).filter((key) => zhKeys.includes(key)), "英文「工单」标签和中文「工单」是词典里同一个键").not.toEqual([]);
});

it("#532 第 2 条：点「工单」后它 aria-selected=true、「对话」为 false，下面换成工单页、对话列表不显示；点回「对话」恢复，项目展开和选中的对话不丢", async () => {
  const { user, sidebar } = await openBoardWithConversation("zh-CN");
  // 甲因为打开了 alpha-two 自动展开；再手动展开乙、确认丙收着。
  await user.click(toggleOf(sidebar, BETA_ID));
  const readTree = () => ({ alpha: expandedOf(sidebar, ALPHA_ID), beta: expandedOf(sidebar, BETA_ID), gamma: expandedOf(sidebar, GAMMA_ID), selected: selectedTreeItem(sidebar) });
  const before = readTree();
  expect(before, "切标签前：甲、乙展开，丙收着，选中 alpha-two").toEqual({ alpha: "true", beta: "true", gamma: "false", selected: OPEN_AGENT });

  await user.click(tabNamed(sidebar, "工单"));
  await waitFor(() => { expect(issuesPage(sidebar), "点「工单」后出现工单页（data-testid=sidebar-issues-page）").not.toBeNull(); });
  expect({ issues: tabNamed(sidebar, "工单").getAttribute("aria-selected"), conversations: tabNamed(sidebar, "对话").getAttribute("aria-selected") })
    .toEqual({ issues: "true", conversations: "false" });
  expect(conversationListShown(sidebar), "工单页时对话列表不显示").toBe(false);
  expect(screen.getByTestId("conversation-view"), "右边打开的对话还在").toBeTruthy();

  await user.click(tabNamed(sidebar, "对话"));
  await waitFor(() => { expect(conversationListShown(sidebar), "点回「对话」后对话列表回来").toBe(true); });
  expect(issuesPage(sidebar), "点回「对话」后工单页不显示").toBeNull();
  expect(tabsOf(sidebar).map((el) => el.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
  expect(readTree(), "切回来后项目展开状态、选中的对话和切之前一样").toEqual(before);
});

it("#532 第 3 条：标签照 WAI-ARIA 标签页做法——选中的 tab 的 aria-controls 指向 role=tabpanel 的页；左右方向键在标签间移动并切换", async () => {
  const { user, sidebar } = await openBoardWithConversation("zh-CN");
  const convPanel = panelOf(tabNamed(sidebar, "对话"));
  expect(convPanel, "「对话」标签的 aria-controls 指向一个 role=tabpanel 的元素").not.toBeNull();
  expect(convPanel?.querySelector('[data-testid="sidebar-project-list"]') ?? null, "「对话」的页里是对话列表").not.toBeNull();

  tabNamed(sidebar, "对话").focus();
  await user.keyboard("{ArrowRight}");
  await waitFor(() => { expect(document.activeElement, "右方向键后焦点到「工单」").toBe(tabNamed(sidebar, "工单")); });
  expect(tabNamed(sidebar, "工单").getAttribute("aria-selected"), "右方向键同时切到「工单」").toBe("true");
  const issuesPanel = panelOf(tabNamed(sidebar, "工单"));
  const page = issuesPage(sidebar);
  expect(issuesPanel, "「工单」标签的 aria-controls 指向一个 role=tabpanel 的元素").not.toBeNull();
  expect(page !== null && issuesPanel?.contains(page) === true, "「工单」的页里是工单页").toBe(true);

  await user.keyboard("{ArrowLeft}");
  await waitFor(() => { expect(document.activeElement, "左方向键后焦点回「对话」").toBe(tabNamed(sidebar, "对话")); });
  expect(tabNamed(sidebar, "对话").getAttribute("aria-selected"), "左方向键同时切回「对话」").toBe("true");
  expect(conversationListShown(sidebar), "切回后显示对话列表").toBe(true);
});

it("#532 第 4 条：工单页上有项目筛选控件，选项是「全部项目」加每个 remote_repo 项目名，本地项目和「其他」不出现，默认「全部项目」", async () => {
  const { user, sidebar } = await openBoardWithConversation("zh-CN");
  const page = await openIssuesPage(user, sidebar);
  const state = await readFilter(user, page);
  expect(state.options[0], "第一项是「全部项目」").toBe("全部项目");
  expect([...state.options].sort(), "选项只有「全部项目」和两个 remote_repo 项目").toEqual(["全部项目", ALPHA, BETA].sort());
  expect(state.options, "本地项目、「其他」不出现").not.toEqual(expect.arrayContaining([GAMMA]));
  expect(state.options, "「其他」不出现").not.toEqual(expect.arrayContaining([OTHER_NAME]));
  expect(state.selected, "默认选中「全部项目」").toBe("全部项目");
});

it("#532 第 5 条：在工单页选了某个项目，切到「对话」再切回「工单」，选中的还是那个项目", async () => {
  const { user, sidebar } = await openBoardWithConversation("zh-CN");
  const page = await openIssuesPage(user, sidebar);
  await chooseFilter(user, page, BETA);
  expect((await readFilter(user, page)).selected, "刚选的是乙").toBe(BETA);

  await user.click(tabNamed(sidebar, "对话"));
  await waitFor(() => { expect(conversationListShown(sidebar)).toBe(true); });
  const back = await openIssuesPage(user, sidebar);
  expect((await readFilter(user, back)).selected, "切走再切回，选中的还是乙").toBe(BETA);
});

async function readNewTexts(locale: Locale): Promise<string[]> {
  const { user, sidebar } = await openBoardWithConversation(locale);
  const page = await openIssuesPage(user, sidebar);
  const filter = await readFilter(user, page);
  const texts = [...new Set([textOf(tabsOf(sidebar)[1] ?? sidebar), filter.options[0] ?? "", ...pageTexts(page, [ALPHA, BETA])])];
  cleanup();
  return texts;
}

it("#532 第 7 条：新加的界面文字（「工单」标签、「全部项目」、工单页占位）来自两份词典的同一个键，英文界面不出现中文", async () => {
  const zh = await readNewTexts("zh-CN");
  const en = await readNewTexts("en");
  expect(zh, "中文界面上有「工单」和「全部项目」").toEqual(expect.arrayContaining(["工单", "全部项目"]));
  expect(zh.length, "中文：至少有标签、「全部项目」、占位三段文字").toBeGreaterThanOrEqual(3);
  expect(zh.filter((text) => keysWithValue("zh-CN", text).length === 0), "中文界面这些文字都是中文词典里某个键的值（不写死在代码里）").toEqual([]);
  expect(en.filter((text) => keysWithValue("en", text).length === 0), "英文界面这些文字都是英文词典里某个键的值").toEqual([]);
  expect(en.filter((text) => /\p{Script=Han}/u.test(text)), "英文界面不出现中文").toEqual([]);
  const zhKeys = new Set(zh.flatMap((text) => keysWithValue("zh-CN", text)));
  const shared = new Set(en.flatMap((text) => keysWithValue("en", text)).filter((key) => zhKeys.has(key)));
  expect(shared.size, "中英文界面上这些文字对应同一批词典键（至少三个）").toBeGreaterThanOrEqual(3);
});
