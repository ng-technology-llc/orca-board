// @vitest-environment happy-dom
import { ISSUE_GROUP_KEYS } from "@orca-board/contract";
import type { Locale } from "@orca-board/i18n";
import { cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { dictKeysFor, isBefore, textNodesOf } from "./sidebar-ci-test-fixture.tsx";
import {
  ALPHA_GROUPS,
  BETA_GROUPS,
  DATA_TEXTS,
  FakeIssuesApi,
  PROJECT_NAMES,
  clickableOf,
  hasNumber,
  issuesOf,
  lastBefore,
  openIssues,
  projectMarker,
  rowOf,
  saysZero,
  titleElement,
  waitForGroups,
  waitForIssue,
  type FakeGroups,
  type GroupHeader,
} from "./sidebar-issues-list-test-fixture.tsx";
import { ALPHA, ALPHA_ID, BETA_ID, chooseFilter, setViewportWidth, textOf } from "./sidebar-issues-test-fixture.tsx";

// #554 验收标准 1、2、6、7（组件测试，宽屏 1280px）：左栏工单页按进度分组的列表。
// 造的数据和读法见 sidebar-issues-list-test-fixture.tsx；3–5 条（读取中、出错重试、重新读、刷新、只列了一部分）见
// BoardApp.sidebar-issues-list.states.test.tsx；第 8 条见 BoardApp.sidebar-project-filter.test.tsx。
// 第 6 条（390px 宽不出现横向滚动）这里只判「行是能点的元素、页上没有写死超过 390px 的宽度」，
// 真的量宽度留到判单时在真浏览器里看。

afterEach(() => {
  cleanup();
  setViewportWidth(1024);
});

/** 一个项目的五组：组标题按顺序、条数对、每张工单在对的组下、每行有工单号。 */
function expectFiveGroups(page: HTMLElement, headers: readonly GroupHeader[], groups: FakeGroups, project: string): void {
  expect(headers, `${project}：五个组标题`).toHaveLength(5);
  ISSUE_GROUP_KEYS.forEach((key, i) => {
    const header = headers[i];
    if (header === undefined) throw new Error(`${project}: no group header #${String(i)}`);
    const count = groups[key].length;
    if (count === 0) expect(saysZero(header.spoken), `${project}「${key}」是空组，读屏念的标题里有 0 或「没有」：${header.spoken}`).toBe(true);
    else expect(hasNumber(header.spoken, count), `${project}「${key}」读屏念的标题里有条数 ${String(count)}：${header.spoken}`).toBe(true);
    for (const issue of groups[key]) {
      const el = titleElement(page, issue.title);
      if (el === null) throw new Error(`${project}: issue "${issue.title}" is not shown`);
      expect(lastBefore(headers, el)?.el, `${project}：#${String(issue.number)} 在第 ${String(i + 1)} 组（${key}）下面`).toBe(header.el);
      expect(hasNumber(textOf(rowOf(el)), issue.number), `${project}：#${String(issue.number)} 那一行显示工单号`).toBe(true);
    }
  });
  expect(headers[2]?.spoken, `${project}：第 3 组是「已开 PR」`).toMatch(/PR|pull request/iu);
  expect(hasNumber(headers[4]?.spoken ?? "", 7), `${project}：第 5 组是「最近 7 天关掉」`).toBe(true);
}

it.each(["en", "zh-CN"] as const)("#554 第 1 条：选了某个项目，按五组从上到下显示，组标题带条数，空组也显示标题和 0（或「没有」），每行有工单号和标题（%s）", async (locale: Locale) => {
  const api = new FakeIssuesApi();
  const { user, page } = await openIssues(locale, api);
  await chooseFilter(user, page, ALPHA);
  await waitForIssue(page, ALPHA_GROUPS.recently_closed[0]?.title ?? "");
  const headers = await waitForGroups(page, 1);
  expectFiveGroups(page, headers, ALPHA_GROUPS, ALPHA);
  for (const issue of issuesOf(BETA_GROUPS)) expect(titleElement(page, issue.title), `选了甲时不显示乙的 #${String(issue.number)}`).toBeNull();
});

it("#554 第 2 条：选「全部项目」，每个 remote_repo 项目一段，段标题是项目名，段内同样按五组", async () => {
  const api = new FakeIssuesApi();
  const { page } = await openIssues("en", api);
  await waitForIssue(page, ALPHA_GROUPS.waiting_on_owner[0]?.title ?? "");
  await waitForIssue(page, BETA_GROUPS.pr_open[0]?.title ?? "");
  const headers = await waitForGroups(page, 2);
  const markers = PROJECT_NAMES.map((name) => {
    const el = projectMarker(page, name);
    if (el === null) throw new Error(`no section title "${name}" on the issues page (outside the filter control)`);
    return { el, name };
  });
  const ordered = [...markers].sort((a, b) => (isBefore(a.el, b.el) ? -1 : 1));
  const sections = ordered.map((marker, i) => {
    const next = ordered[i + 1];
    const own = headers.filter((h) => lastBefore(ordered, h.el)?.el === marker.el && (next === undefined || lastBefore([next], h.el) === undefined));
    return { name: marker.name, headers: own };
  });
  for (const section of sections) {
    expect(section.headers.length, `「${section.name}」段里正好五个组标题（跟在段标题后面、下一段前面）`).toBe(5);
    const groups = section.name === ALPHA ? ALPHA_GROUPS : BETA_GROUPS;
    expectFiveGroups(page, section.headers, groups, section.name);
    for (const issue of issuesOf(groups)) {
      const el = titleElement(page, issue.title);
      if (el === null) throw new Error(`issue ${issue.title} missing`);
      expect(lastBefore(ordered, el)?.name, `#${String(issue.number)} 在「${section.name}」段里`).toBe(section.name);
    }
  }
  expect([...new Set(api.calls)].sort(), "「全部项目」只读两个 remote_repo 项目").toEqual([ALPHA_ID, BETA_ID].sort());
});

it("#554 第 6 条（jsdom 能判的部分）：每行是能点的按钮或链接，页上没有写死超过 390px 的宽度", async () => {
  const api = new FakeIssuesApi();
  const { page } = await openIssues("en", api);
  await waitForIssue(page, BETA_GROUPS.in_progress[0]?.title ?? "");
  await waitForGroups(page, 2);
  for (const issue of [...issuesOf(ALPHA_GROUPS), ...issuesOf(BETA_GROUPS)]) {
    const el = titleElement(page, issue.title);
    if (el === null) throw new Error(`issue ${issue.title} missing`);
    const clickable = clickableOf(el);
    expect(clickable, `#${String(issue.number)} 那一行是 <button> / <a href> / role=button / role=link`).not.toBeNull();
    const native = clickable === null || clickable.tagName === "BUTTON" || clickable.tagName === "A";
    expect(native || clickable.hasAttribute("tabindex"), `#${String(issue.number)} 那一行不是原生按钮/链接时能用键盘聚焦（有 tabindex）`).toBe(true);
  }
  const wide = [page, ...Array.from(page.querySelectorAll<HTMLElement>("*"))].filter((el) => {
    const style = el.getAttribute("style") ?? "";
    return Array.from(style.matchAll(/(?:^|;)\s*(?:min-)?width\s*:\s*(\d+(?:\.\d+)?)px/gu)).some((m) => Number(m[1]) > 390);
  });
  expect(wide.map((el) => el.outerHTML.slice(0, 120)), "页上没有写死超过 390px 的宽度 / 最小宽度").toEqual([]);
});

interface SeenTexts {
  readonly offenders: string[];
  readonly keys: Set<string>;
  readonly han: string[];
  readonly headers: string[];
}

async function readTexts(locale: Locale): Promise<SeenTexts> {
  const api = new FakeIssuesApi();
  const { page } = await openIssues(locale, api);
  await waitForIssue(page, BETA_GROUPS.in_progress[0]?.title ?? "");
  const headers = await waitForGroups(page, 2);
  const attrs = Array.from(page.querySelectorAll<HTMLElement>("[aria-label], [title], [placeholder]"))
    .filter((el) => el.closest("select") === null)
    .flatMap((el) => [el.getAttribute("aria-label"), el.getAttribute("title"), el.getAttribute("placeholder")])
    .filter((t): t is string => t !== null);
  const all = [...textNodesOf(page).map((n) => n.data), ...attrs, ...headers.map((h) => h.spoken)].map((t) => t.trim()).filter((t) => t !== "");
  const keys = new Set<string>();
  const offenders = all.filter((text) => {
    const left = DATA_TEXTS.reduce((acc, d) => acc.split(d).join(""), text);
    if (!/\p{L}/u.test(left)) return false;
    // 读屏念的组标题可能是「组名 + 条数」拼起来的：去掉开头或结尾的条数再查。
    const withoutCount = [text.replace(/[\s(（[·:：,，、-]*\d+[)）\]]?\s*$/u, ""), text.replace(/^\s*\d+[\s·:：,，、-]*/u, "")];
    const matched = [text, ...withoutCount].flatMap((t) => dictKeysFor(locale, t));
    matched.forEach((key) => keys.add(key));
    return matched.length === 0;
  });
  const seen = { offenders, keys, han: all.filter((t) => /\p{Script=Han}/u.test(t)), headers: headers.map((h) => h.spoken) };
  cleanup();
  return seen;
}

it("#554 第 7 条：中英文界面上工单页的固定文字（含读屏念的组标题）都来自两份词典的同一批键，英文界面没有中文；读屏能念出每组名字和条数", async () => {
  const zh = await readTexts("zh-CN");
  const en = await readTexts("en");
  expect(zh.offenders, "中文界面每段固定文字都是中文词典里某个键（含带占位符的模板）的值").toEqual([]);
  expect(en.offenders, "英文界面每段固定文字都是英文词典里某个键的值").toEqual([]);
  expect(en.han, "英文界面不出现中文").toEqual([]);
  for (const spoken of [...zh.headers, ...en.headers]) {
    expect(/\p{L}/u.test(spoken.replace(/\d+/gu, "")), `读屏念的组标题里有组名：${spoken}`).toBe(true);
    expect(/\d|\bnone\b|\bno\b|没有|无/iu.test(spoken), `读屏念的组标题里有条数：${spoken}`).toBe(true);
  }
  expect(new Set(en.headers.slice(0, 5)).size, "英文五个组名各不相同").toBe(5);
  expect(new Set(zh.headers.slice(0, 5)).size, "中文五个组名各不相同").toBe(5);
  const shared = [...en.keys].filter((key) => zh.keys.has(key));
  expect(shared.length, "中英文界面上的固定文字用的是同一批词典键（至少五个组名）").toBeGreaterThanOrEqual(5);
});
