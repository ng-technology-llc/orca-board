// @vitest-environment happy-dom
import { enMessages, zhCnMessages, type Locale } from "@orca-board/i18n";
import { cleanup, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  ALPHA_REFRESHED_RUN,
  ALPHA_RUNS,
  BETA_RUNS,
  FakeCiApi,
  NAMED_QUEUED,
  UNNAMED_QUEUED,
  dataTextsOf,
  deferred,
  makeCiProjects,
  makeCiProjectsAfterRefresh,
  makeCiProjectsAlphaTimeout,
  makeCiProjectsWithEmptyWorkflowName,
  makeEmptyCiProjects,
  type FakeCiProject,
} from "./sidebar-ci-test-data.ts";
import {
  buttonsNamed,
  dictKeysFor,
  isBuiltInRelativeTime,
  openCi,
  rowFor,
  runLink,
  textNodesOf,
  waitForRun,
} from "./sidebar-ci-test-fixture.tsx";
import { setViewportWidth, textOf } from "./sidebar-issues-test-fixture.tsx";

// #546 验收标准 8–12（组件测试，宽屏 1280px）：左栏「CI」标签页的出错重试、读取中、空、刷新、工作流名兜底词、中英文。
// 造的数据见 sidebar-ci-test-data.ts，读法见 sidebar-ci-test-fixture.tsx；1–7 条见 BoardApp.sidebar-ci-tab.test.tsx。

afterEach(() => {
  cleanup();
  setViewportWidth(1024);
});

it("#546 第 8 条：一个项目出错（timeout）显示对应的话和「重试」，点重试重新请求；别的项目照常显示", async () => {
  const ci = new FakeCiApi(makeCiProjectsAlphaTimeout());
  const { user, page } = await openCi("en", ci);
  await waitForRun(page, BETA_RUNS.running);
  await waitFor(() => { expect(textOf(page), "甲出错：显示词典里 timeout 的话").toContain(enMessages["errors.github.timeout"]); });
  expect(runLink(page, BETA_RUNS.done), "乙照常显示").not.toBeNull();
  const retry = buttonsNamed(page, /retry|try again/iu)[0];
  if (retry === undefined) throw new Error("甲出错时页上没有「重试」按钮");

  const before = ci.calls.length;
  ci.reply = () => makeCiProjects();
  await user.click(retry);
  await waitFor(() => { expect(ci.calls.length, "点重试重新请求 ci.list").toBeGreaterThan(before); });
  await waitForRun(page, ALPHA_RUNS.queued);
  await waitFor(() => { expect(textOf(page), "重试成功后出错的话消失").not.toContain(enMessages["errors.github.timeout"]); });
});

function dictTextNodes(page: HTMLElement, locale: Locale, pattern: RegExp): string[] {
  return textNodesOf(page).map((n) => n.data.trim()).filter((t) => pattern.test(t) && dictKeysFor(locale, t).length > 0);
}

it("#546 第 9 条（读取中）：接口没回时显示读取中，回了以后显示运行", async () => {
  const ci = new FakeCiApi([]);
  const pending = deferred<readonly FakeCiProject[]>();
  ci.reply = () => pending.promise;
  const { page } = await openCi("en", ci);
  await waitFor(() => { expect(dictTextNodes(page, "en", /loading/iu), "接口没回时显示词典里的「读取中」").not.toEqual([]); });
  pending.resolve(makeCiProjects());
  await waitForRun(page, ALPHA_RUNS.queued);
  expect(textOf(page), "回了以后不再显示读取中").not.toMatch(/loading/iu);
});

it("#546 第 9 条（没有 GitHub 项目 / 三组都空）：各显示专门的一句，两句不同", async () => {
  const none = await openCi("en", new FakeCiApi([]), { withGithubProjects: false });
  const noGithub = await waitFor(() => {
    const found = dictTextNodes(none.page, "en", /github/iu);
    expect(found, "没有 GitHub 项目时显示词典里专门那句（提到 GitHub）").not.toEqual([]);
    return found;
  });
  cleanup();

  const empty = await openCi("en", new FakeCiApi(makeEmptyCiProjects()));
  const noRuns = await waitFor(() => {
    const found = dictTextNodes(empty.page, "en", /\bno\b.*\b(runs?|ci|workflows?)\b/iu);
    expect(found, "有项目但三组都空时显示词典里「没有 CI 运行」一类的话").not.toEqual([]);
    return found;
  });
  expect(empty.page.querySelector('a[href*="/actions/runs/"]'), "三组都空时没有运行行").toBeNull();
  expect(noRuns.filter((t) => noGithub.includes(t)), "「没有运行」和「没有 GitHub 项目」不是同一句").toEqual([]);
});

it("#546 第 10 条：点「刷新」重新请求 ci.list", async () => {
  const ci = new FakeCiApi(makeCiProjects());
  const { user, page } = await openCi("en", ci);
  await waitForRun(page, ALPHA_RUNS.queued);
  const refresh = buttonsNamed(page, /refresh/iu)[0];
  if (refresh === undefined) throw new Error("CI 页上没有「刷新」按钮");
  const before = ci.calls.length;
  expect(before, "切到 CI 页时读过一次").toBeGreaterThanOrEqual(1);
  ci.reply = () => makeCiProjectsAfterRefresh();
  await user.click(refresh);
  await waitFor(() => { expect(ci.calls.length, "点刷新重新请求 ci.list").toBeGreaterThan(before); });
  await waitForRun(page, ALPHA_REFRESHED_RUN);
});

it.each(["en", "zh-CN"] as const)("#546 第 11 条：工作流名为空的运行显示词典里的兜底词（%s）", async (locale) => {
  const { page } = await openCi(locale, new FakeCiApi(makeCiProjectsWithEmptyWorkflowName()));
  await waitForRun(page, UNNAMED_QUEUED);
  await waitForRun(page, NAMED_QUEUED.url);
  const named = new Set(textNodesOf(rowFor(page, NAMED_QUEUED.url)).map((n) => n.data.trim()));
  const unnamedRow = rowFor(page, UNNAMED_QUEUED);
  expect(textOf(unnamedRow), "不显示 null / undefined").not.toMatch(/\bnull\b|\bundefined\b/iu);
  const onlyUnnamed = textNodesOf(unnamedRow).map((n) => n.data.trim()).filter((t) => !named.has(t));
  expect(onlyUnnamed, "工作流名为空的行在工作流名的位置有字").not.toEqual([]);
  expect(onlyUnnamed.filter((t) => dictKeysFor(locale, t).length === 0), "这些字是词典里的兜底词").toEqual([]);
});

interface FixedTexts {
  readonly offenders: string[];
  readonly keys: Set<string>;
  readonly han: string[];
}

function readFixedTexts(page: HTMLElement, locale: Locale, data: readonly string[]): FixedTexts {
  const attrs = Array.from(page.querySelectorAll<HTMLElement>("[aria-label], [title], [placeholder]"))
    .filter((el) => el.closest("select") === null)
    .flatMap((el) => ["aria-label", "title", "placeholder"].map((name) => el.getAttribute(name) ?? ""));
  const texts = [...textNodesOf(page).map((n) => n.data), ...attrs].map((t) => t.trim()).filter((t) => t !== "");
  const offenders: string[] = [];
  const keys = new Set<string>();
  for (const text of texts) {
    const rest = data.reduce((acc, d) => acc.split(d).join(""), text);
    if (!/\p{L}/u.test(rest)) continue;
    const matched = dictKeysFor(locale, text);
    for (const key of matched) keys.add(key);
    if (matched.length === 0 && !isBuiltInRelativeTime(locale, text)) offenders.push(text);
  }
  return { offenders, keys, han: texts.filter((t) => /\p{Script=Han}/u.test(t)) };
}

it("#546 第 12 条：中英文两种界面下 CI 页上的固定文字都来自词典，英文界面没有中文", async () => {
  const data = dataTextsOf(makeCiProjects());
  const read = async (locale: Locale): Promise<FixedTexts> => {
    const { page } = await openCi(locale, new FakeCiApi(makeCiProjects()));
    await waitForRun(page, BETA_RUNS.done);
    await waitFor(() => { expect(textOf(page)).toContain((locale === "en" ? enMessages : zhCnMessages)["errors.github.no_access"]); });
    const seen = readFixedTexts(page, locale, data);
    cleanup();
    return seen;
  };
  const zh = await read("zh-CN");
  const en = await read("en");
  expect(zh.offenders, "中文界面每段固定文字都是中文词典里某个键的值").toEqual([]);
  expect(en.offenders, "英文界面每段固定文字都是英文词典里某个键的值").toEqual([]);
  expect(en.han, "英文界面不出现中文").toEqual([]);
  const shared = [...en.keys].filter((key) => zh.keys.has(key));
  expect(shared.length, "中英文界面上的固定文字用的是同一批词典键（三组标题、三种结论、机器标记、在线忙闲等）").toBeGreaterThanOrEqual(8);
});
